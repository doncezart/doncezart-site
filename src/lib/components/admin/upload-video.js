// Sends a video to the server in chunks, a few at a time. A chunk that fails
// (connection drop, server restart) is retried on its own, so a long upload
// survives a hiccup.

const PARALLEL = 4;
const RETRIES = 6;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** JSON request to the admin API; throws the server's own error message. */
export async function videoApi(path, method = 'GET', body, signal) {
	const res = await fetch(`/admin/videos${path}`, {
		method,
		signal,
		headers: body ? { 'content-type': 'application/json' } : {},
		body: body ? JSON.stringify(body) : undefined
	});
	// A signed-out admin is redirected to the login page, which isn't JSON.
	if (res.redirected) throw new Error('You have been signed out. Sign in again in another tab, then retry.');
	const data = await res.json().catch(() => null);
	if (!res.ok || !data) throw Object.assign(new Error(data?.error ?? `The server answered ${res.status}.`), { status: res.status });
	return data;
}

/** One chunk. XHR, because fetch can't report upload progress. */
function putChunk(url, blob, onProgress, signal) {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		const abort = () => xhr.abort();
		signal.addEventListener('abort', abort, { once: true });
		xhr.open('PUT', url);
		xhr.setRequestHeader('content-type', 'application/octet-stream');
		xhr.upload.onprogress = (e) => onProgress(e.loaded);
		xhr.onload = () => {
			if (xhr.status === 200) return resolve();
			let message = `The server answered ${xhr.status}.`;
			if (xhr.status === 413) message = 'The server refuses chunks this big. Set BODY_SIZE_LIMIT=64M in its environment.';
			else try { message = JSON.parse(xhr.responseText).error ?? message; } catch { /* not JSON */ }
			reject(Object.assign(new Error(message), { status: xhr.status }));
		};
		xhr.onerror = () => reject(new Error('The connection dropped.'));
		xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
		xhr.onloadend = () => signal.removeEventListener('abort', abort);
		xhr.send(blob);
	});
}

/**
 * @param {File} file
 * @param {{ signal: AbortSignal, onStart: (id: string) => void, onProgress: (sent: number) => void }} o
 * @returns {Promise<object>} the video as the server describes it
 */
export async function uploadVideo(file, { signal, onStart, onProgress }) {
	const { id, partSize } = await videoApi('', 'POST', { filename: file.name, size: file.size, type: file.type }, signal);
	onStart(id);

	const parts = Math.ceil(file.size / partSize);
	const sent = new Array(parts).fill(0);
	const report = () => onProgress(Math.min(file.size, sent.reduce((a, b) => a + b, 0)));
	let next = 0;
	// Gives up on the other chunks as soon as one has failed for good.
	const stop = new AbortController();
	const cancel = () => stop.abort();
	signal.addEventListener('abort', cancel, { once: true });

	async function worker() {
		while (next < parts && !stop.signal.aborted) {
			const i = next++;
			const chunk = file.slice(i * partSize, (i + 1) * partSize);
			for (let attempt = 1; ; attempt++) {
				try {
					await putChunk(`/admin/videos/${id}/parts/${i + 1}`, chunk, (n) => { sent[i] = n; report(); }, stop.signal);
					sent[i] = chunk.size;
					report();
					break;
				} catch (e) {
					sent[i] = 0;
					report();
					const final = e.name === 'AbortError' || [404, 413].includes(e.status) || attempt === RETRIES;
					if (final) {
						stop.abort();
						throw e;
					}
					await wait(1000 * 2 ** (attempt - 1));
				}
			}
		}
	}

	const results = await Promise.allSettled(Array.from({ length: Math.min(PARALLEL, parts) }, worker));
	signal.removeEventListener('abort', cancel);
	signal.throwIfAborted();
	// The first real failure, not the chunks that were cancelled because of it.
	const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
	if (failed.length) throw failed.find((e) => e.name !== 'AbortError') ?? failed[0];
	return videoApi(`/${id}`, 'POST', { action: 'finish' }, signal);
}
