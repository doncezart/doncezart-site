/**
 * Uploaded videos, from the first chunk to a playable set of qualities.
 *
 *   uploading → preparing → queued → processing → ready   (or failed)
 *
 * The browser sends the original in chunks, which go straight on to R2 under
 * videos/<id>/. The server then reads its details and a poster frame
 * ("preparing") and queues it. One video at a time is encoded, in steps:
 * everything up to 1080p first, so it can be watched soon, then 1440p, then 4K.
 *
 * The queue lives in Postgres: if the server restarts mid-encode, the job is
 * picked up again and finished steps are kept.
 */
import crypto from 'node:crypto';
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { env } from '$env/dynamic/private';
import { db } from '$lib/server/db/index.js';
import { artwork, discoveryItem, videoAsset } from '$lib/server/db/schema.ts';
import {
	abortMultipart, deletePrefixFromR2, finishMultipart, getFromR2,
	publicUrl, startMultipart, uploadPart, uploadToR2
} from '$lib/server/r2.js';
import { encode, encoderTools, ladder, makePoster, makePreview, masterPlaylist, probe } from '$lib/server/video-encode.js';

// Cloudflare refuses requests over 100 MB; R2 wants parts of at least 5 MB and
// at most 10,000 of them, so 8 MB parts allow files up to about 78 GB.
export const PART_SIZE = 8 * 1024 * 1024;
const MAX_SIZE = PART_SIZE * 10_000;

const MAX_ATTEMPTS = 4;
const HEARTBEAT_MS = 15_000;
const ABANDONED_AFTER = '48 hours';

export const VIDEO_ID = /^[a-f0-9]{20}$/;
const folder = (id) => `videos/${id}/`;

export async function getAsset(id) {
	if (!VIDEO_ID.test(id ?? '')) return null;
	const [row] = await db.select().from(videoAsset).where(eq(videoAsset.id, id)).limit(1);
	return row ?? null;
}

/** id → asset, for lists. */
export async function assetsById(ids) {
	const wanted = [...new Set(ids.filter(Boolean))];
	if (!wanted.length) return {};
	const rows = await db.select().from(videoAsset).where(inArray(videoAsset.id, wanted));
	return Object.fromEntries(rows.map((r) => [r.id, r]));
}

const update = (id, values) => db.update(videoAsset).set(values).where(eq(videoAsset.id, id));

// ── Upload ─────────────────────────────────────────────

/** @throws {Error} with a message meant for the admin */
export async function createAsset({ filename, size, type }) {
	if (!(Number.isSafeInteger(size) && size > 0)) throw new Error('That file is empty.');
	if (size > MAX_SIZE) throw new Error('That file is over 78 GB, the most one upload can hold.');
	if (!(await encoderTools()).ok) throw new Error('ffmpeg is not installed on the server, so videos cannot be processed.');

	const id = crypto.randomBytes(10).toString('hex');
	const ext = /\.([a-z0-9]{2,5})$/i.exec(filename)?.[1].toLowerCase() ?? 'mp4';
	const sourceKey = `${folder(id)}source.${ext}`;
	const uploadId = await startMultipart(sourceKey, /^video\/[\w.+-]+$/.test(type ?? '') ? type : 'application/octet-stream');
	const [row] = await db
		.insert(videoAsset)
		.values({ id, filename: filename.slice(0, 200), sizeBytes: size, sourceKey, uploadId })
		.returning();
	return row;
}

export async function putPart(asset, n, body) {
	const parts = Math.ceil(asset.sizeBytes / PART_SIZE);
	if (asset.status !== 'uploading' || !asset.uploadId) throw new Error('This upload is already finished.');
	if (!(Number.isInteger(n) && n >= 1 && n <= parts)) throw new Error('Unknown part.');
	const expected = n < parts ? PART_SIZE : asset.sizeBytes - PART_SIZE * (parts - 1);
	if (body.length !== expected) throw new Error(`Part ${n} arrived incomplete.`);
	await uploadPart(asset.sourceKey, asset.uploadId, n, body);
}

export async function finishUpload(asset) {
	if (asset.status !== 'uploading') return;
	await finishMultipart(asset.sourceKey, asset.uploadId, asset.sizeBytes);
	await update(asset.id, { status: 'preparing', uploadId: null, heartbeatAt: new Date() });
	prepare(asset).then(kick, (e) => (e instanceof Gone ? deletePrefixFromR2(folder(asset.id)) : fail(asset.id, e)));
}

export async function retryAsset(asset) {
	if (asset.status !== 'failed' || asset.uploadId) return;
	await update(asset.id, { status: 'queued', error: null, attempts: 0, progress: 0 });
	kick();
}

/**
 * Remove a video and its files. Its row goes first: a running encode notices
 * and stops, then cleans up whatever it had still been uploading.
 */
export async function deleteAsset(id) {
	const asset = await getAsset(id);
	if (!asset) return;
	await db.delete(videoAsset).where(eq(videoAsset.id, id));
	if (current?.id === id) current.abort.abort(new Gone());
	if (asset.uploadId) await abortMultipart(asset.sourceKey, asset.uploadId).catch(() => {});
	await deletePrefixFromR2(folder(id));
}

/** deleteAsset for after a saved form: the entry is already fine, so only log problems. */
export const discardAsset = (id) =>
	id ? deleteAsset(id).catch((e) => console.error(`[video] ${id}: cleanup failed:`, e?.message ?? e)) : null;

/** Is any artwork or Discovery item using this video? */
export async function isAttached(id) {
	const [a] = await db.select({ id: artwork.id }).from(artwork).where(eq(artwork.videoAssetId, id)).limit(1);
	if (a) return true;
	const [d] = await db.select({ id: discoveryItem.id }).from(discoveryItem).where(eq(discoveryItem.videoAssetId, id)).limit(1);
	return !!d;
}

/**
 * The uploaded video a submitted form refers to.
 * @returns {Promise<{ asset?: import('$lib/server/db/schema.ts').VideoAsset, error?: string }>}
 */
export async function assetFromForm(data) {
	const asset = await getAsset(data.get('video_asset_id')?.toString());
	if (!asset) return { error: 'Upload a video first.' };
	if (asset.status === 'failed') return { error: `That video could not be processed: ${asset.error}` };
	if (!asset.posterUrl) return { error: 'The video is still being uploaded. Try again in a moment.' };
	return { asset };
}

/** The poster frame as a File, to use as a cover image. */
export async function posterFile(asset) {
	const { Body } = await getFromR2(`${folder(asset.id)}poster.jpg`);
	return new File([await Body.transformToByteArray()], 'poster.jpg', { type: 'image/jpeg' });
}

/** The frame at `seconds`, as a JPEG, for a hand-picked thumbnail. */
export async function frameAt(asset, seconds) {
	const url = publicUrl(asset.sourceKey);
	const meta = await probe(url);
	return makePoster(url, meta, undefined, Math.min(seconds, Math.max(0, meta.duration - 0.1)));
}

// ── What pages get ─────────────────────────────────────

/** For the admin's upload panel. */
export const adminVideo = (a) =>
	a && {
		id: a.id,
		status: a.status,
		filename: a.filename,
		size: a.sizeBytes,
		width: a.width,
		height: a.height,
		duration: a.duration,
		posterUrl: a.posterUrl,
		sourceUrl: a.uploadId ? null : publicUrl(a.sourceKey),
		qualities: a.renditions.map((r) => r.q),
		progress: a.progress,
		error: a.error
	};

/** For the player, or null while nothing can be played yet. */
export function publicVideo(asset, origin) {
	if (!asset?.masterKey) return null;
	const base = cdnAllows(origin, asset.masterKey) ? env.R2_PUBLIC_URL : '/media';
	return {
		id: asset.id,
		src: `${base}/${asset.masterKey}`,
		poster: asset.posterUrl,
		duration: asset.duration,
		width: asset.width,
		height: asset.height,
		qualities: asset.renditions.map((r) => r.q)
	};
}

// Players read the files with fetch(), which the CDN only allows once the
// bucket has a CORS rule. Until then they come through /media on this site.
// Checked now and then in the background, so adding the rule is enough.
const cors = { ok: false, checked: 0 };
function cdnAllows(origin, key) {
	if (Date.now() - cors.checked > 10 * 60_000) {
		cors.checked = Date.now();
		// The unique query keeps this answer out of the CDN's cache of the real file.
		fetch(`${publicUrl(key)}?cors=${Date.now()}`, { headers: { Origin: origin }, signal: AbortSignal.timeout(10_000) })
			.then((r) => {
				cors.ok = r.ok && ['*', origin].includes(r.headers.get('access-control-allow-origin'));
				return r.body?.cancel();
			})
			.catch(() => { cors.ok = false; });
	}
	return cors.ok;
}

// ── Processing ─────────────────────────────────────────

/** The video was deleted while we were working on it. */
class Gone extends Error {}
/** The server is shutting down; someone else will finish the job. */
class Shutdown extends Error {}

async function fail(id, e) {
	if (e instanceof Gone || e instanceof Shutdown) return;
	console.error(`[video] ${id}:`, e?.message ?? e);
	await update(id, { status: 'failed', error: String(e?.message ?? e).slice(0, 500) }).catch(() => {});
}

/**
 * Read the file's details and make the poster and hover preview. The poster is
 * saved first: from then on the admin's form can be submitted.
 */
async function prepare(asset, signal) {
	const url = publicUrl(asset.sourceKey);
	const meta = await probe(url, signal);
	const save = async (values) => {
		const [row] = await update(asset.id, values).returning();
		if (!row) throw new Gone();
		return row;
	};

	const poster = await makePoster(url, meta, signal);
	const posterUrl = await uploadToR2(poster, `${folder(asset.id)}poster.jpg`, 'image/jpeg');
	await save({ width: meta.width, height: meta.height, duration: meta.duration, posterUrl });

	const preview = await makePreview(url, meta, signal);
	const previewUrl = await uploadToR2(preview, `${folder(asset.id)}preview.mp4`, 'video/mp4');
	return save({
		previewUrl,
		status: sql`case when ${videoAsset.status} = 'preparing' then 'queued' else ${videoAsset.status} end`
	});
}

/** Discovery items saved before the hover preview was done get it now. */
const linkPreview = (asset) =>
	db
		.update(discoveryItem)
		.set({ previewUrl: asset.previewUrl })
		.where(and(eq(discoveryItem.videoAssetId, asset.id), isNull(discoveryItem.previewUrl)));

const TYPES = { mp4: 'video/mp4', m3u8: 'application/vnd.apple.mpegurl' };

/** @type {{ id: string, abort: AbortController } | null} the video being encoded here */
let current = null;
let stopping = false;

/**
 * Take the oldest waiting video, or one whose server died mid-way (no
 * heartbeat). Ones that can't be watched at all yet go first. Safe to call
 * from several servers at once.
 */
async function claim() {
	const [row] = await db
		.update(videoAsset)
		.set({ status: 'processing', heartbeatAt: new Date(), attempts: sql`${videoAsset.attempts} + 1` })
		.where(sql`${videoAsset.id} = (
			select id from video_asset
			where status = 'queued'
				or (status = 'processing' and heartbeat_at < now() - interval '2 minutes')
				or (status = 'preparing' and heartbeat_at < now() - interval '15 minutes')
			order by master_key is not null, created_at limit 1 for update skip locked
		)`)
		.returning();
	return row;
}

async function othersUnwatchable() {
	const [row] = await db
		.select({ id: videoAsset.id })
		.from(videoAsset)
		.where(and(eq(videoAsset.status, 'queued'), isNull(videoAsset.masterKey)))
		.limit(1);
	return !!row;
}

async function processAsset(asset) {
	// Out of memory kills the whole server, so a video that keeps doing it must not loop.
	if (asset.attempts > MAX_ATTEMPTS) throw new Error('Encoding kept getting interrupted, so it was stopped.');

	const { id } = asset;
	const { signal } = current.abort;
	let progress = asset.progress;
	const beat = setInterval(() => {
		db.update(videoAsset).set({ heartbeatAt: new Date(), progress }).where(eq(videoAsset.id, id)).returning({ id: videoAsset.id })
			.then((rows) => { if (!rows.length) current?.abort.abort(new Gone()); }, () => { /* next beat retries */ });
	}, HEARTBEAT_MS / 3);

	try {
		if (!asset.previewUrl) asset = await prepare(asset, signal);
		await linkPreview(asset);
		const url = publicUrl(asset.sourceKey);
		const meta = await probe(url, signal);
		const rungs = ladder(meta);
		// The big sizes go one by one: together they need too much memory.
		const steps = [
			rungs.filter((r) => r.q <= 1080),
			...rungs.filter((r) => r.q > 1080).reverse().map((r) => [r])
		].filter((s) => s.length);
		// Rough share of the work, by pixels, for the progress bar.
		const cost = steps.map((s) => s.reduce((sum, r) => sum + r.width * r.height, 0));
		const total = cost.reduce((a, b) => a + b, 0);

		let renditions = asset.renditions;
		let before = 0;
		for (const [i, step] of steps.entries()) {
			if (!step.every((r) => renditions.some((done) => done.q === r.q))) {
				const made = await encode({
					url, meta, rungs: step, signal,
					put: (name, body) => uploadToR2(body, folder(id) + name, TYPES[name.split('.').pop()]),
					onProgress: (f) => { progress = Math.min(99, Math.round(((before + f * cost[i]) / total) * 100)); }
				});
				renditions = [...renditions, ...made].sort((a, b) => b.q - a.q);
				// A new name each time: these files are cached forever.
				const masterKey = `${folder(id)}master-${renditions.length}.m3u8`;
				await uploadToR2(Buffer.from(masterPlaylist(renditions)), masterKey, TYPES.m3u8);
				signal.throwIfAborted();
				await update(id, { renditions, masterKey, attempts: 0 });

				// Let other videos become watchable before this one gets its 4K.
				if (i < steps.length - 1 && (await othersUnwatchable())) {
					await update(id, { status: 'queued', progress });
					return;
				}
			}
			before += cost[i];
		}
		const rows = await update(id, { status: 'ready', progress: 100, error: null }).returning({ id: videoAsset.id });
		if (!rows.length) throw new Gone();
	} finally {
		clearInterval(beat);
	}
}

/** Work through the queue, one video at a time. Does nothing if already running. */
async function kick() {
	if (current || stopping) return;
	// Claims the slot before the first await, so two calls can't both start.
	current = { id: '', abort: new AbortController() };
	try {
		for (let asset; !stopping && (asset = await claim()); ) {
			current = { id: asset.id, abort: new AbortController() };
			try {
				await processAsset(asset);
			} catch (e) {
				if (e instanceof Shutdown) {
					await update(asset.id, { status: 'queued', attempts: Math.max(0, asset.attempts - 1) });
				} else if (e instanceof Gone) {
					await deletePrefixFromR2(folder(asset.id));
				} else {
					await fail(asset.id, e);
				}
			}
		}
	} catch (e) {
		console.error('[video] queue:', e?.message ?? e);
	} finally {
		current = null;
	}
}

/** Delete uploads that never made it into an artwork or Discovery item. */
async function sweep() {
	const rows = await db
		.select({ id: videoAsset.id })
		.from(videoAsset)
		.where(and(
			lt(videoAsset.createdAt, sql`now() - ${ABANDONED_AFTER}::interval`),
			sql`not exists (select 1 from artwork a where a.video_asset_id = ${videoAsset.id})`,
			sql`not exists (select 1 from discovery_item d where d.video_asset_id = ${videoAsset.id})`
		));
	for (const { id } of rows) await discardAsset(id);
}

/** Started once with the production server; picks up work left by a previous one. */
export function startVideoWorker() {
	setInterval(kick, 60_000).unref();
	setInterval(() => sweep().catch((e) => console.error('[video] sweep:', e?.message ?? e)), 60 * 60_000).unref();
	kick();
	process.once('sveltekit:shutdown', () => {
		stopping = true;
		current?.abort.abort(new Shutdown());
	});
}
