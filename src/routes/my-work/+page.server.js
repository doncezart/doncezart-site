import { db } from '$lib/server/db/index.js';
import { artwork, artworkImage, artworkTag, tag, category, subcategory } from '$lib/server/db/schema.ts';
import { desc, and, eq, isNull } from 'drizzle-orm';
import { videoStats } from '$lib/server/video-artwork.js';
import { assetsById, publicVideo } from '$lib/server/video-assets.js';
import { fmtDuration } from '$lib/data/video.js';

export async function load({ url }) {
	const artworks = await db
		.select()
		.from(artwork)
		.where(and(eq(artwork.visible, true), isNull(artwork.deletedAt)))
		.orderBy(desc(artwork.createdAt));
	const allTags = await db.select().from(tag);
	const atRows = await db.select().from(artworkTag);
	const aiRows = await db.select().from(artworkImage);
	const categories = await db.select().from(category).orderBy(category.name);
	const subcategories = await db.select().from(subcategory).orderBy(subcategory.name);

	const tagMap = Object.fromEntries(allTags.map(t => [t.id, t]));
	const artworkTags = {};
	for (const row of atRows) {
		if (!artworkTags[row.artworkId]) artworkTags[row.artworkId] = [];
		if (tagMap[row.tagId]) artworkTags[row.artworkId].push(tagMap[row.tagId]);
	}

	const artworkImages = {};
	for (const row of aiRows) {
		if (!artworkImages[row.artworkId]) artworkImages[row.artworkId] = [];
		artworkImages[row.artworkId].push({
			imageUrl: row.imageUrl,
			thumbnailUrl: row.thumbnailUrl,
			position: row.position
		});
	}
	for (const key in artworkImages) {
		artworkImages[key].sort((a, b) => a.position - b.position);
	}

	const categoryFilters = [
		{ id: 'all', label: 'All' },
		...categories.map(c => ({ id: c.slug, label: c.name }))
	];

	const subcategoryFilters = {};
	for (const cat of categories) {
		const subs = subcategories.filter(s => s.categoryId === cat.id);
		if (subs.length > 0) {
			subcategoryFilters[cat.slug] = [
				{ id: 'all', label: 'All' },
				...subs.map(s => ({ id: s.slug, label: s.name }))
			];
		}
	}

	// Live numbers for video entries (cached 30 min in youtube.js).
	const stats = Object.fromEntries(
		await Promise.all(
			artworks.filter(a => a.displayMode === 'video' && a.videoId).map(async a => [a.id, await videoStats(a.videoId)])
		)
	);

	// Uploaded videos; ones still being encoded stay off the page until they can play.
	const assets = await assetsById(artworks.map(a => a.videoAssetId));
	const videos = Object.fromEntries(
		artworks.filter(a => a.videoAssetId).map(a => [a.id, publicVideo(assets[a.videoAssetId], url.origin)])
	);

	return {
		artworks: artworks.filter(a => !a.videoAssetId || videos[a.id]).map(a => {
			const images = artworkImages[a.id] || [];
			return {
				id: a.id,
				title: a.title,
				slug: a.slug,
				src: a.displayMode === 'before-after' && images.length >= 2 ? images[1].imageUrl : a.imageUrl,
				fullSrc: a.imageUrl,
				alt: a.title,
				category: a.category,
				subcategory: a.subcategory,
				displayMode: a.displayMode,
				carouselDirection: a.carouselDirection || 'horizontal',
				hasCaseStudy: !!(a.caseStudyId),
				tags: artworkTags[a.id] ?? [],
				images: images.map(img => img.imageUrl),
				imageCount: images.length || 1,
				videoId: a.displayMode === 'video' ? a.videoId : null,
				video: videos[a.id] ?? null,
				views: a.showViews ? stats[a.id]?.views ?? null : null,
				duration: videos[a.id] ? fmtDuration(videos[a.id].duration) : stats[a.id]?.duration ?? null,
				channel: stats[a.id]?.channel ?? null
			};
		}),
		categoryFilters,
		subcategoryFilters
	};
}
