import { json } from '@sveltejs/kit';
import { adminVideo, deleteAsset, finishUpload, getAsset, isAttached, retryAsset } from '$lib/server/video-assets.js';

const notFound = () => json({ error: 'That video no longer exists.' }, { status: 404 });

/** Progress, polled by the upload panel. */
export async function GET({ params }) {
	const asset = await getAsset(params.id);
	return asset ? json(adminVideo(asset)) : notFound();
}

/** { action: 'finish' } once every part is in, or { action: 'retry' } after a failure. */
export async function POST({ params, request }) {
	const asset = await getAsset(params.id);
	if (!asset) return notFound();
	const { action } = await request.json().catch(() => ({}));
	try {
		if (action === 'finish') await finishUpload(asset);
		else if (action === 'retry') await retryAsset(asset);
		else return json({ error: 'Unknown action.' }, { status: 400 });
	} catch (e) {
		console.error(`[video] ${asset.id} ${action}:`, e);
		return json({ error: e.message }, { status: 400 });
	}
	return json(adminVideo(await getAsset(params.id)));
}

/** Cancel an upload. Videos in use are removed by editing or deleting their entry. */
export async function DELETE({ params }) {
	if (await isAttached(params.id)) return json({ error: 'This video is in use.' }, { status: 409 });
	await deleteAsset(params.id);
	return json({ deleted: true });
}
