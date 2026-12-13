import { db } from '$lib/server/db/index.js';
import { sql } from 'drizzle-orm';
import { encoderTools } from '$lib/server/video-encode.js';

export async function GET() {
	let dbOk = false;
	try {
		await db.execute(sql`select 1`);
		dbOk = true;
	} catch {
		dbOk = false;
	}
	// ffmpeg is reported but doesn't make the site unhealthy: only video uploads need it.
	const { ok: ffmpeg } = await encoderTools();
	const body = JSON.stringify({ ok: dbOk, db: dbOk, ffmpeg, ts: Date.now() });
	return new Response(body, {
		status: dbOk ? 200 : 503,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store'
		}
	});
}
