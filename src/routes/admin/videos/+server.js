import { json } from '@sveltejs/kit';
import { createAsset, PART_SIZE } from '$lib/server/video-assets.js';

// Start a video upload: { filename, size, type } → { id, partSize }. The file
// follows in parts (./[id]/parts/[n]) and is closed with POST ./[id].
export async function POST({ request }) {
	const b = await request.json().catch(() => null);
	if (typeof b?.filename !== 'string') return json({ error: 'Missing file name.' }, { status: 400 });
	try {
		const { id } = await createAsset(b);
		return json({ id, partSize: PART_SIZE });
	} catch (e) {
		console.error('[video] create:', e);
		return json({ error: e.message }, { status: 400 });
	}
}
