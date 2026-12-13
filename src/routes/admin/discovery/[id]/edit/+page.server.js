import { db } from '$lib/server/db/index.js';
import {
	discoveryItem, discoveryItemImage, discoveryItemTag,
	discoverySection, discoveryTag, auditEvent
} from '$lib/server/db/schema.ts';
import { eq, asc } from 'drizzle-orm';
import { uploadToR2 } from '$lib/server/r2.js';
import { extractFrame } from '$lib/server/video.js';
import { adminVideo, assetFromForm, discardAsset, frameAt, getAsset, publicVideo } from '$lib/server/video-assets.js';
import { fail, redirect, error } from '@sveltejs/kit';
import { slugify, validateUploads, processAndUpload } from '$lib/server/upload.js';

function extractYoutubeId(input) {
	if (!input) return null;
	const trimmed = input.trim();
	if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
	try {
		const url = new URL(trimmed);
		if (url.hostname.includes('youtube.com')) return url.searchParams.get('v');
		if (url.hostname === 'youtu.be') return url.pathname.slice(1).split('?')[0];
	} catch {}
	return null;
}

export async function load({ params, url }) {
	const id = Number(params.id);
	if (!id) error(404, 'Not found');

	const [item] = await db.select().from(discoveryItem).where(eq(discoveryItem.id, id));
	if (!item) error(404, 'Item not found');

	const images = await db
		.select()
		.from(discoveryItemImage)
		.where(eq(discoveryItemImage.itemId, id))
		.orderBy(asc(discoveryItemImage.position));

	const itemTagRows = await db
		.select()
		.from(discoveryItemTag)
		.where(eq(discoveryItemTag.itemId, id));
	const currentTagIds = new Set(itemTagRows.map(r => r.tagId));

	const sections = await db.select().from(discoverySection).orderBy(asc(discoverySection.position));
	const allTags = await db.select().from(discoveryTag).orderBy(discoveryTag.name);

	const asset = await getAsset(item.videoAssetId);

	return {
		item,
		video: adminVideo(asset),
		player: publicVideo(asset, url.origin),
		images,
		sections,
		allTags: allTags.map(t => ({ ...t, checked: currentTagIds.has(t.id) }))
	};
}

export const actions = {
	update: async ({ request, params, locals, getClientAddress }) => {
		const id = Number(params.id);
		if (!id) return fail(400, { error: 'Invalid id.' });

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

		const [existing] = await db.select().from(discoveryItem).where(eq(discoveryItem.id, id));
		if (!existing) return fail(404, { error: 'Item not found.' });

		const slug = slugify(title);
		const ts = Date.now();
		let imageUrl = existing.imageUrl;
		let thumbnailUrl = existing.thumbnailUrl;
		let youtubeId = existing.youtubeId;
		let existingPreviewUrl = existing.previewUrl;
		let carouselImages = null;
		let videoAssetId = existing.videoAssetId;

		// Determine mediaType: youtube toggle > uploaded file type > keep existing
		let mediaType = existing.mediaType;

		if (youtubeInput) {
			mediaType = 'youtube';
			youtubeId = extractYoutubeId(youtubeInput);
			if (!youtubeId) return fail(400, { error: 'Invalid YouTube URL or video ID.' });
			thumbnailUrl = `https://img.youtube.com/vi/${youtubeId}/mqdefault.jpg`;
			imageUrl = null;
			videoAssetId = null;

		} else if (data.get('video_asset_id')) {
			const { asset, error: problem } = await assetFromForm(data);
			if (problem) return fail(400, { error: problem });
			youtubeId = null;
			if (asset.id !== existing.videoAssetId) {
				mediaType = 'video';
				videoAssetId = asset.id;
				imageUrl = null;
				thumbnailUrl = asset.posterUrl;
				existingPreviewUrl = asset.previewUrl;
			}

		} else {
			youtubeId = null;
			const mediaFile = data.get('media');
			const hasNewFile = mediaFile instanceof File && mediaFile.size > 0;

			if (hasNewFile) {
				if (mediaFile.type.startsWith('image/')) {
					videoAssetId = null;
					const allFiles = data.getAll('media').filter(f => f instanceof File && f.size > 0);
					const v = validateUploads(allFiles);
					if (!v.ok) return fail(400, { error: v.message });
					if (allFiles.length > 1) {
						mediaType = 'carousel';
						try {
							const results = await Promise.all(
								allFiles.map((f, i) => processAndUpload(f, `discovery/${slug}-${ts}-${i}`))
							);
							imageUrl = results[0].imageUrl;
							thumbnailUrl = results[0].thumbnailUrl;
							carouselImages = results;
						} catch (e) {
							console.error('[admin/discovery/edit] carousel upload failed:', e);
							return fail(400, { error: e.message || 'Image upload failed.' });
						}
					} else {
						mediaType = 'image';
						try {
							const r = await processAndUpload(mediaFile, `discovery/${slug}-${ts}`);
							imageUrl = r.imageUrl;
							thumbnailUrl = r.thumbnailUrl;
						} catch (e) {
							console.error('[admin/discovery/edit] image upload failed:', e);
							return fail(400, { error: e.message || 'Image upload failed.' });
						}
					}
					youtubeId = null;
				} else {
					return fail(400, { error: 'Unsupported file type.' });
				}
			}
		}

		// non-video types have no preview
		if (mediaType !== 'video') existingPreviewUrl = null;

		await db.update(discoveryItem)
			.set({
				title, description, notes, sectionId, mediaType,
				imageUrl, thumbnailUrl, youtubeId, videoAssetId,
				previewUrl: existingPreviewUrl,
				sourceUrl, creatorName, creatorUrl, visible,
				updatedAt: new Date()
			})
			.where(eq(discoveryItem.id, id));

		if (mediaType === 'carousel' && carouselImages !== null) {
			await db.delete(discoveryItemImage).where(eq(discoveryItemImage.itemId, id));
			await db.insert(discoveryItemImage).values(
				carouselImages.map((img, i) => ({
					itemId: id,
					imageUrl: img.imageUrl,
					thumbnailUrl: img.thumbnailUrl,
					position: i
				}))
			);
		}

		await db.delete(discoveryItemTag).where(eq(discoveryItemTag.itemId, id));
		if (tagIds.length > 0) {
			await db.insert(discoveryItemTag).values(tagIds.map(tagId => ({ itemId: id, tagId })));
		}

		await db.insert(auditEvent).values({
			actorId: locals.user?.id ?? null,
			actorUsername: locals.user?.username ?? null,
			action: 'discovery.update',
			entityType: 'discovery_item',
			entityId: String(id),
			payload: { mediaType, sectionId },
			ip: getClientAddress()
		});

		// The uploaded video this item had before, if it was swapped for something else.
		if (existing.videoAssetId !== videoAssetId) await discardAsset(existing.videoAssetId);

		redirect(303, '/admin/discovery');
	},

	regen_thumb: async ({ request, params, locals, getClientAddress }) => {
		const id = Number(params.id);
		if (!id) return fail(400, { error: 'Invalid id.' });

		const data = await request.formData();
		const offsetRaw = data.get('offset')?.toString().trim();
		const offset = Math.max(0, parseFloat(offsetRaw) || 0);

		const [item] = await db.select().from(discoveryItem).where(eq(discoveryItem.id, id));
		if (!item) return fail(404, { error: 'Item not found.' });
		const asset = await getAsset(item.videoAssetId);
		if (item.mediaType !== 'video' || !(asset || item.imageUrl)) {
			return fail(400, { error: 'Thumbnail regeneration is only supported for video items.' });
		}

		try {
			const frameBuffer = asset ? await frameAt(asset, offset) : extractFrame(item.imageUrl, offset);
			const ts = Date.now();
			const thumbUrl = await uploadToR2(frameBuffer, `discovery/thumbs/${id}-${ts}.jpg`, 'image/jpeg');
			await db.update(discoveryItem)
				.set({ thumbnailUrl: thumbUrl, updatedAt: new Date() })
				.where(eq(discoveryItem.id, id));
			await db.insert(auditEvent).values({
				actorId: locals.user?.id ?? null,
				actorUsername: locals.user?.username ?? null,
				action: 'discovery.regen_thumb',
				entityType: 'discovery_item',
				entityId: String(id),
				payload: { offset },
				ip: getClientAddress()
			});
			return { success: true, thumbUrl };
		} catch (e) {
			console.error(e);
			return fail(500, { error: 'Thumbnail generation failed: ' + (e.message ?? String(e)) });
		}
	}
};
