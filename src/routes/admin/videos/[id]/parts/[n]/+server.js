import { json } from '@sveltejs/kit';
import { getAsset, putPart } from '$lib/server/video-assets.js';

/** One raw chunk of the file, passed on to R2. Safe to send again after a failure. */
export async function PUT({ params, request }) {
	const asset = await getAsset(params.id);
	if (!asset) return json({ error: 'That upload no longer exists.' }, { status: 404 });
	const body = Buffer.from(await request.arrayBuffer());
	try {
		await putPart(asset, Number(params.n), body);
	} catch (e) {
		console.error(`[video] ${asset.id} part ${params.n}:`, e?.message ?? e);
		return json({ error: e.message }, { status: 400 });
	}
	return json({ ok: true });
}
