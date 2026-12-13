import { error } from '@sveltejs/kit';
import { getFromR2 } from '$lib/server/r2.js';
import { VIDEO_ID } from '$lib/server/video-assets.js';

// Streams a video's playlists and segments from R2 on this domain, for as long
// as the CDN has no CORS rule (see cdnAllows in video-assets.js). The files
// never change, so Cloudflare keeps the segments at its edge.
const PLAYABLE = /^(master-\d+\.m3u8|\d+\/(index\.m3u8|init\w*\.mp4|seg_\d+\.mp4))$/;

export async function GET({ params }) {
	if (!VIDEO_ID.test(params.id) || !PLAYABLE.test(params.path)) error(404, 'Not found');
	let file;
	try {
		file = await getFromR2(`videos/${params.id}/${params.path}`);
	} catch (e) {
		if (e?.name === 'NoSuchKey') error(404, 'Not found');
		throw e;
	}
	return new Response(file.Body.transformToWebStream(), {
		headers: {
			'Content-Type': file.ContentType,
			'Content-Length': String(file.ContentLength),
			'Cache-Control': 'public, max-age=31536000, immutable'
		}
	});
}
