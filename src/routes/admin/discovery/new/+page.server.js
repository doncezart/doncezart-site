import { db } from '$lib/server/db/index.js';
import {
	discoveryItem,
	discoveryItemImage,
	discoveryItemTag,
	discoverySection,
	discoveryTag,
	auditEvent
} from '$lib/server/db/schema.ts';
import { asc } from 'drizzle-orm';
import { assetFromForm } from '$lib/server/video-assets.js';
import { fail, redirect } from '@sveltejs/kit';
import { slugify, validateUploads, processAndUpload } from '$lib/server/upload.js';

function extractYoutubeId(input) {
	if (!input) return null;
	const trimmed = input.trim();
	if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
	try {
		const url = new URL(trimmed);
		if (url.hostname.includes('youtube.com')) return url.searchParams.get('v');
		if (url.hostname === 'youtu.be') return url.pathname.slice(1).split('?')[0];
	} catch {
		/* not a URL */
	}
	return null;
}

export async function load() {
	const sections = await db.select().from(discoverySection).orderBy(asc(discoverySection.position));
	const tags = await db.select().from(discoveryTag).orderBy(discoveryTag.name);
	return { sections, tags };
}

export const actions = {
	default: async ({ request, locals, getClientAddress }) => {
		const data = await request.formData();
		const title = data.get('title')?.toString().trim();
		const description = data.get('description')?.toString().trim() || null;
		const notes = data.get('notes')?.toString().trim() || null;
		const sectionId = Number(data.get('section_id'));
		const creatorName = data.get('creator_name')?.toString().trim() || null;
		const creatorUrl = data.get('creator_url')?.toString().trim() || null;
		const sourceUrl = data.get('source_url')?.toString().trim() || null;
		const tagIds = data.getAll('tags').map(Number).filter(Boolean);
		const youtubeInput = data.get('youtube_url')?.toString().trim() || null;
		const visible = data.get('visible') === 'true';

		if (!title || !sectionId) {
			return fail(400, { error: 'Title and section are required.' });
		}

		// Determine mediaType from what was submitted
		let mediaType;
		let video = null; // an uploaded video, already on the server
		let imageFiles = [];
		if (youtubeInput) {
			mediaType = 'youtube';
		} else if (data.get('video_asset_id')) {
			const { asset, error } = await assetFromForm(data);
			if (error) return fail(400, { error });
			video = asset;
			mediaType = 'video';
		} else {
			const allFiles = data.getAll('media').filter((f) => f instanceof File && f.size > 0);
			if (allFiles.length === 0) {
				return fail(400, { error: 'Please upload a file or enter a YouTube URL.' });
			}
			imageFiles = allFiles;
			const v = validateUploads(imageFiles);
			if (!v.ok) return fail(400, { error: v.message });
			mediaType = imageFiles.length > 1 ? 'carousel' : 'image';
		}

		const slug = slugify(title) || `item-${Date.now()}`;
		const ts = Date.now();
		let imageUrl = null;
		let thumbnailUrl = video?.posterUrl ?? null;
		let youtubeId = null;
		let carouselImages = [];

		try {
			if (mediaType === 'youtube') {
				youtubeId = extractYoutubeId(youtubeInput);
				if (!youtubeId) return fail(400, { error: 'Invalid YouTube URL or video ID.' });
				thumbnailUrl = `https://img.youtube.com/vi/${youtubeId}/mqdefault.jpg`;
			} else if (mediaType === 'image') {
				const r = await processAndUpload(imageFiles[0], `discovery/${slug}-${ts}`);
				imageUrl = r.imageUrl;
				thumbnailUrl = r.thumbnailUrl;
			} else if (mediaType === 'carousel') {
				carouselImages = await Promise.all(
					imageFiles.map((f, i) => processAndUpload(f, `discovery/${slug}-${ts}-${i}`))
				);
				imageUrl = carouselImages[0].imageUrl;
				thumbnailUrl = carouselImages[0].thumbnailUrl;
			}
		} catch (e) {
			console.error('[admin/discovery/new] media pipeline failed:', e);
			return fail(400, { error: e.message || 'Media upload failed.' });
		}

		try {
			await db.transaction(async (tx) => {
				const [row] = await tx
					.insert(discoveryItem)
					.values({
						sectionId,
						title,
						description,
						notes,
						mediaType,
						imageUrl,
						thumbnailUrl,
						youtubeId,
						videoAssetId: video?.id ?? null,
						previewUrl: video?.previewUrl ?? null,
						sourceUrl,
						creatorName,
						creatorUrl,
						visible
					})
					.returning({ id: discoveryItem.id });

				if (mediaType === 'carousel' && carouselImages.length > 0) {
					await tx.insert(discoveryItemImage).values(
						carouselImages.map((img, i) => ({
							itemId: row.id,
							imageUrl: img.imageUrl,
							thumbnailUrl: img.thumbnailUrl,
							position: i
						}))
					);
				}

				if (tagIds.length > 0) {
					await tx
						.insert(discoveryItemTag)
						.values(tagIds.map((tagId) => ({ itemId: row.id, tagId })));
				}

				await tx.insert(auditEvent).values({
					actorId: locals.user?.id ?? null,
					actorUsername: locals.user?.username ?? null,
					action: 'discovery.create',
					entityType: 'discovery_item',
					entityId: String(row.id),
					payload: { sectionId, mediaType, slug },
					ip: getClientAddress()
				});
			});
		} catch (e) {
			console.error('[admin/discovery/new] DB insert failed:', e);
			return fail(500, { error: 'Database error. Please retry.' });
		}

		redirect(303, '/admin/discovery');
	}
};
