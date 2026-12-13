/**
 * ffmpeg work for uploaded videos: reading the file's details, a poster frame,
 * a short hover preview, and the HLS qualities the player switches between.
 *
 * Everything runs as a child process at low priority, never blocking the
 * server, and reads the original straight from its URL (no local copy).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, statfs } from 'node:fs/promises';
import { freemem, setPriority, tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { nominalQuality } from '$lib/data/video.js';

const SEGMENT_SECONDS = 4;
const MIN_FREE_DISK = 1.5 * 1024 ** 3;
const MIN_FREE_MEMORY = 1.5 * 1024 ** 3;

// kbps are peaks; quiet footage uses far less (crf decides).
const RUNGS = [
	{ q: 2160, kbps: 28000 },
	{ q: 1440, kbps: 14000 },
	{ q: 1080, kbps: 8000 },
	{ q: 720, kbps: 4000 },
	{ q: 480, kbps: 1800 },
	{ q: 360, kbps: 900 }
];

/** Only network input: a crafted playlist must not be able to read local files. */
const input = (url) => [
	'-protocol_whitelist', 'http,https,tls,tcp',
	'-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '30',
	'-i', url
];

// The production image sets LD_LIBRARY_PATH to newer system libraries than the
// installed ffmpeg was built for, which can stop it from starting.
const { LD_LIBRARY_PATH: _unused, ...childEnv } = process.env;

/**
 * Run a command. Resolves with stdout; rejects with the last error lines.
 * @param {string} bin
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, timeout?: number, nice?: number, onLine?: (line: string) => void }} [opts]
 */
function run(bin, args, { signal, timeout, nice = 5, onLine } = {}) {
	return new Promise((resolve, reject) => {
		signal?.throwIfAborted();
		const child = spawn(bin, args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
		const kill = () => child.kill('SIGKILL');
		let timedOut = false;
		const timer = timeout && setTimeout(() => { timedOut = true; kill(); }, timeout);
		signal?.addEventListener('abort', kill, { once: true });
		// Visitors come first: let the web server win the CPU.
		if (child.pid) try { setPriority(child.pid, nice); } catch { /* not allowed here */ }

		let out = '';
		let err = '';
		child.stdout.setEncoding('utf8').on('data', (chunk) => {
			out += chunk;
			if (!onLine) return;
			const lines = out.split('\n');
			out = lines.pop();
			lines.forEach(onLine);
		});
		child.stderr.setEncoding('utf8').on('data', (chunk) => { err = (err + chunk).slice(-4000); });

		const done = (fn, value) => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', kill);
			fn(value);
		};
		child.on('error', (e) =>
			done(reject, e.code === 'ENOENT' ? new Error(`${bin} is not installed on the server.`) : e)
		);
		child.on('close', (code, sig) => {
			if (signal?.aborted) return done(reject, signal.reason);
			if (timedOut) return done(reject, new Error(`${bin} took too long.`));
			if (code === 0) return done(resolve, out);
			const why = err.trim().split('\n').slice(-3).join(' ').slice(0, 400);
			done(reject, new Error(why || `${bin} stopped (${sig ?? `code ${code}`}).`));
		});
	});
}

let _tools = null;
/** Is ffmpeg usable here, and can it convert HDR? Checked once. */
export function encoderTools() {
	_tools ??= Promise.all([
		run('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 15_000 }),
		run('ffmpeg', ['-hide_banner', '-filters'], { timeout: 15_000 }),
		run('ffprobe', ['-version'], { timeout: 15_000 })
	]).then(
		([encoders, filters]) => ({ ok: /\blibx264\b/.test(encoders), hdr: /\bzscale\b/.test(filters) && /\btonemap\b/.test(filters) }),
		() => ({ ok: false, hdr: false })
	);
	return _tools;
}

const ratio = (s) => {
	const [a, b = 1] = String(s ?? '').split(/[/:]/).map(Number);
	return a > 0 && b > 0 ? a / b : 0;
};

/** Size, length, frame rate and colour of a video. Throws if it isn't one. */
export async function probe(url, signal) {
	const json = await run(
		'ffprobe',
		['-v', 'error', '-protocol_whitelist', 'http,https,tls,tcp', '-show_format', '-show_streams', '-of', 'json', url],
		{ signal, timeout: 90_000 }
	);
	const { streams = [], format = {} } = JSON.parse(json);
	const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
	const duration = Number(format.duration ?? v?.duration);
	if (!v || !v.width || !(duration > 0)) throw new Error('This file has no playable video in it.');

	// Phones store vertical video sideways with a rotation flag; ffmpeg applies it.
	const turn = Number(v.tags?.rotate ?? v.side_data_list?.find((d) => d.rotation != null)?.rotation ?? 0);
	const sar = ratio(v.sample_aspect_ratio) || 1;
	let [width, height] = [Math.round(v.width * sar), v.height];
	if (Math.abs(turn) % 180 === 90) [width, height] = [height, width];

	const fps = ratio(v.avg_frame_rate) || ratio(v.r_frame_rate) || 30;
	return {
		width,
		height,
		duration,
		fps: Math.min(fps, 60),
		hdr: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer),
		audio: streams.some((s) => s.codec_type === 'audio'),
		colour: [v.color_primaries, v.color_transfer, v.color_space]
	};
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Frame size of quality `q` for this video. Never larger than the original. */
function sizeFor(meta, q) {
	const k = Math.min(1, q / nominalQuality(meta.width, meta.height));
	return { width: even(meta.width * k), height: even(meta.height * k) };
}

/** Which qualities to make: the original's own (4K at most) and every standard one below it. */
export function ladder(meta) {
	const own = nominalQuality(meta.width, meta.height);
	const rungs = RUNGS.filter((r) => r.q <= own);
	// An in-between size (900p, 270p) also gets its own quality, unless a standard one is close enough.
	if (!rungs.length || rungs[0].q < own * 0.9) {
		if (own < RUNGS[0].q) {
			const above = RUNGS.findLast((r) => r.q > own);
			rungs.unshift({ q: own, kbps: Math.round(above.kbps * (own / above.q) ** 2) });
		}
	}
	const boost = meta.fps > 40 ? 1.5 : 1;
	return rungs.map((r) => ({ ...r, ...sizeFor(meta, r.q), kbps: Math.round(r.kbps * boost) }));
}

/** Filters turning the original into plain 8-bit video of the given size. */
function toSdr(meta, { width, height }, hdrTools) {
	const scale = `scale=${width}:${height}:flags=bicubic,setsar=1`;
	if (!meta.hdr || !hdrTools) return `${scale},format=yuv420p`;
	return (
		`${scale},zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,` +
		`tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`
	);
}

/** Colour tags for the output: the original's own, or bt709 once HDR is converted. */
function colourTags(meta, hdrTools) {
	const [primaries, transfer, matrix] = meta.colour.map((c) =>
		!c || c === 'unknown' || (meta.hdr && hdrTools) ? 'bt709' : c
	);
	return ['-color_primaries', primaries, '-color_trc', transfer, '-colorspace', matrix];
}

async function withTempDir(fn) {
	const dir = await mkdtemp(join(tmpdir(), 'video-'));
	try {
		return await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** A JPEG of the frame at `at` seconds, or a representative one from early on. */
export async function makePoster(url, meta, signal, at = null) {
	const { hdr } = await encoderTools();
	const size = sizeFor(meta, Math.min(1080, nominalQuality(meta.width, meta.height)));
	return withTempDir(async (dir) => {
		const file = join(dir, 'poster.jpg');
		await run('ffmpeg', [
			'-v', 'error', '-nostdin', '-y',
			'-ss', String(at ?? Math.min(meta.duration * 0.1, 30)),
			...input(url),
			'-map', '0:v:0', '-vf', `${at == null ? 'thumbnail=24,' : ''}${toSdr(meta, size, hdr)}`,
			'-frames:v', '1', '-q:v', '2', file
		], { signal, timeout: 180_000 });
		return readFile(file);
	});
}

/** The first 5 seconds, small and silent, for hover previews. */
export async function makePreview(url, meta, signal) {
	const { hdr } = await encoderTools();
	const size = sizeFor(meta, Math.min(480, nominalQuality(meta.width, meta.height)));
	return withTempDir(async (dir) => {
		const file = join(dir, 'preview.mp4');
		await run('ffmpeg', [
			'-v', 'error', '-nostdin', '-y', '-t', '5',
			...input(url),
			'-map', '0:v:0', '-an', '-vf', toSdr(meta, size, hdr),
			'-c:v', 'libx264', '-preset', 'fast', '-crf', '24', '-movflags', '+faststart', file
		], { signal, timeout: 180_000 });
		return readFile(file);
	});
}

/** The RFC 6381 codec string ("avc1.640028") from an fMP4 init segment. */
function codecOf(init) {
	const at = init.indexOf('avcC');
	if (at < 0) throw new Error('Encoder output has no H.264 header.');
	return `avc1.${init.subarray(at + 5, at + 8).toString('hex')}`;
}

/**
 * Encode some qualities in one go. Finished segments are handed to `put` and
 * deleted while ffmpeg is still running, so disk use stays small.
 *
 * @param {object} o
 * @param {string} o.url
 * @param {Awaited<ReturnType<typeof probe>>} o.meta
 * @param {ReturnType<typeof ladder>} o.rungs  largest first
 * @param {(name: string, body: Buffer) => Promise<void>} o.put
 * @param {(fraction: number) => void} o.onProgress
 * @param {AbortSignal} o.signal
 */
export async function encode({ url, meta, rungs, put, onProgress, signal }) {
	const { hdr } = await encoderTools();
	// The server runs other things too: rather late than at their expense.
	while (freemem() < MIN_FREE_MEMORY) await sleep(15_000, null, { signal });
	const disk = await statfs(tmpdir());
	if (disk.bavail * disk.bsize < MIN_FREE_DISK) throw new Error('The server is almost out of disk space.');

	const [top, ...rest] = rungs;
	// Shrink (and fix colours) once, then make the smaller sizes from that.
	const filters = [
		`[0:v:0]fps=${meta.fps.toFixed(3)},${toSdr(meta, top, hdr)},split=${rungs.length}${rungs.map((_, i) => `[s${i}]`).join('')}`,
		'[s0]null[v0]',
		...rest.map((r, i) => `[s${i + 1}]scale=${r.width}:${r.height}:flags=bicubic[v${i + 1}]`)
	].join(';');

	const perStream = rungs.flatMap((r, i) => [
		'-map', `[v${i}]`,
		`-maxrate:v:${i}`, `${r.kbps}k`,
		`-bufsize:v:${i}`, `${r.kbps * 2}k`
	]);
	const audio = meta.audio
		? [...rungs.flatMap(() => ['-map', '0:a:0']), '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000']
		: [];

	return withTempDir(async (dir) => {
		/** @type {Map<string, number>} segment → bytes */
		const sizes = new Map();
		const uploadFinished = async () => {
			for (const r of rungs) {
				const names = await readdir(join(dir, String(r.q))).catch(() => []);
				const ready = names.filter((n) => /^seg_\d+\.mp4$/.test(n));
				for (let i = 0; i < ready.length; i += 4) {
					await Promise.all(ready.slice(i, i + 4).map(async (n) => {
						const body = await readFile(join(dir, String(r.q), n));
						await put(`${r.q}/${n}`, body);
						sizes.set(`${r.q}/${n}`, body.length);
						await rm(join(dir, String(r.q), n));
					}));
				}
			}
		};

		// Stop ffmpeg if uploading fails, not just when the caller gives up.
		const stop = new AbortController();
		const either = AbortSignal.any([signal, stop.signal]);
		let running = true;
		const uploader = (async () => {
			try {
				while (running) {
					await uploadFinished();
					await sleep(1000);
				}
			} catch (e) {
				stop.abort(e);
				throw e;
			}
		})();
		uploader.catch(() => {}); // awaited below; this only silences the gap

		try {
			await run('ffmpeg', [
				'-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1',
				'-threads', '2', ...input(url),
				'-filter_complex', filters,
				...perStream, ...audio,
				'-c:v', 'libx264', '-profile:v', 'high', '-crf', '20',
				'-preset', top.q > 1080 ? 'veryfast' : 'faster',
				// Every thread and lookahead frame sits in memory, which adds up at 4K.
				// Measured: about 0.7 GB at most this way (1.2 GB for HDR), 1.4 GB without.
				'-threads:v', '2', '-x264-params', 'sync-lookahead=0',
				// Every quality starts a new segment on the same frame, so switching is seamless.
				'-sc_threshold', '0', '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS / 2})`,
				...colourTags(meta, hdr),
				'-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
				'-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'vod',
				'-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments+temp_file',
				'-hls_segment_filename', join(dir, '%v', 'seg_%05d.mp4'),
				'-var_stream_map', rungs.map((r, i) => `v:${i}${meta.audio ? `,a:${i}` : ''},name:${r.q}`).join(' '),
				join(dir, '%v', 'index.m3u8')
			], {
				signal: either,
				nice: 15, // after quick jobs for a form someone is filling in
				onLine: (line) => {
					const us = /^out_time_us=(\d+)/.exec(line);
					if (us) onProgress(Math.min(1, Number(us[1]) / 1e6 / meta.duration));
				}
			});
		} finally {
			running = false;
		}
		await uploader;
		await uploadFinished();

		return Promise.all(rungs.map(async (r) => {
			const folder = join(dir, String(r.q));
			const playlist = await readFile(join(folder, 'index.m3u8'), 'utf8');
			const initName = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)[1];
			const init = await readFile(join(folder, initName));
			await put(`${r.q}/${initName}`, init);
			await put(`${r.q}/index.m3u8`, Buffer.from(playlist));

			let peak = 0, bytes = 0, seconds = 0;
			for (const [, secs, name] of playlist.matchAll(/#EXTINF:([\d.]+),\s*\n(\S+)/g)) {
				const size = sizes.get(`${r.q}/${name}`);
				if (!size) throw new Error(`Segment ${name} was not uploaded.`);
				bytes += size;
				seconds += Number(secs);
				// A fraction-of-a-second tail would make a meaningless peak.
				if (Number(secs) > 1) peak = Math.max(peak, (size * 8) / Number(secs));
			}
			const average = Math.round((bytes * 8) / seconds);
			return {
				q: r.q, width: r.width, height: r.height, fps: Number(meta.fps.toFixed(3)),
				bandwidth: Math.max(average, Math.round(peak)), average,
				codecs: codecOf(init) + (meta.audio ? ',mp4a.40.2' : '')
			};
		}));
	});
}

/** The playlist that lists every quality. 720p goes first: some players start with it. */
export function masterPlaylist(renditions) {
	const first = renditions.find((r) => r.q <= 720) ?? renditions.at(-1);
	const order = [first, ...renditions.filter((r) => r !== first)];
	return [
		'#EXTM3U',
		'#EXT-X-VERSION:7',
		'#EXT-X-INDEPENDENT-SEGMENTS',
		...order.flatMap((r) => [
			`#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},AVERAGE-BANDWIDTH=${r.average},RESOLUTION=${r.width}x${r.height},FRAME-RATE=${r.fps.toFixed(3)},CODECS="${r.codecs}"`,
			`${r.q}/index.m3u8`
		]),
		''
	].join('\n');
}
