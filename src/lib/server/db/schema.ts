import { pgTable, text, integer, bigint, doublePrecision, timestamp, boolean, serial, jsonb, index, primaryKey } from 'drizzle-orm/pg-core';

// ── Auth ───────────────────────────────────────────────
export const user = pgTable('user', {
    id: text('id').primaryKey(),
    age: integer('age'),
    username: text('username').notNull().unique(),
    passwordHash: text('password_hash').notNull()
});

export const session = pgTable('session', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => user.id),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull()
});

// ── Uploaded videos ────────────────────────────────────
// One row per uploaded file. The original sits in R2 (source_key); the server
// encodes it into several HLS qualities next to it. See lib/server/video-assets.js.
export const videoAsset = pgTable('video_asset', {
    id: text('id').primaryKey(),
    status: text('status').notNull().default('uploading'), // uploading | preparing | queued | processing | ready | failed
    filename: text('filename').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sourceKey: text('source_key').notNull(),
    uploadId: text('upload_id'),
    width: integer('width'),
    height: integer('height'),
    duration: doublePrecision('duration'),
    posterUrl: text('poster_url'),
    previewUrl: text('preview_url'),
    masterKey: text('master_key'), // set once at least one set of qualities is playable
    renditions: jsonb('renditions').$type<{ q: number; width: number; height: number; bandwidth: number; average: number; codecs: string; fps: number }[]>().notNull().default([]),
    progress: integer('progress').notNull().default(0),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    statusIdx: index('video_asset_status_idx').on(t.status, t.createdAt)
}));

// ── Artworks ───────────────────────────────────────────
export const artwork = pgTable('artwork', {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    imageUrl: text('image_url').notNull(),
    thumbnailUrl: text('thumbnail_url'),
    category: text('category').notNull(),
    subcategory: text('subcategory'),
    blurDataUrl: text('blur_data_url'),
    displayMode: text('display_mode').notNull().default('single'), // single | carousel | before-after | video
    videoId: text('video_id'), // YouTube video id when displayMode is 'video'
    videoAssetId: text('video_asset_id').references(() => videoAsset.id, { onDelete: 'set null' }), // or an uploaded video
    showViews: boolean('show_views').notNull().default(true), // YouTube view count on My Work
    carouselDirection: text('carousel_direction').notNull().default('horizontal'),
    caseStudyId: integer('case_study_id'),
    hasCaseStudy: boolean('has_case_study').notNull().default(false),
    caseStudyContent: text('case_study_content'),
    visible: boolean('visible').notNull().default(true),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    visibleIdx: index('artwork_visible_idx').on(t.visible, t.deletedAt),
    categoryIdx: index('artwork_category_idx').on(t.category)
}));

// ── Artwork Images ─────────────────────────────────────
export const artworkImage = pgTable('artwork_image', {
    id: serial('id').primaryKey(),
    artworkId: integer('artwork_id').notNull().references(() => artwork.id, { onDelete: 'cascade' }),
    imageUrl: text('image_url').notNull(),
    thumbnailUrl: text('thumbnail_url'),
    blurDataUrl: text('blur_data_url'),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
});

// ── Case Studies ───────────────────────────────────────
export const caseStudy = pgTable('case_study', {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    slug: text('slug').notNull().unique(),
    content: text('content'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
});

// ── Categories ─────────────────────────────────────────
export const category = pgTable('category', {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    slug: text('slug').notNull().unique(),
    aspectRatio: text('aspect_ratio').notNull().default('1/1')
});

export const subcategory = pgTable('subcategory', {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    categoryId: integer('category_id').notNull().references(() => category.id, { onDelete: 'cascade' })
});

// ── Tags ───────────────────────────────────────────────
export const tag = pgTable('tag', {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    slug: text('slug').notNull().unique()
});

export const artworkTag = pgTable('artwork_tag', {
    artworkId: integer('artwork_id').notNull().references(() => artwork.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id').notNull().references(() => tag.id, { onDelete: 'cascade' })
});

// ── Slug Redirects ─────────────────────────────────────
// Old artwork slug → current slug, for 301s after a rename.
export const slugRedirect = pgTable('slug_redirect', {
    fromSlug: text('from_slug').primaryKey(),
    toSlug: text('to_slug').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
});

// ── Services (sales pages) ─────────────────────────────
export const service = pgTable('service', {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    tagline: text('tagline'),
    body: text('body'),
    priceFrom: integer('price_from'),
    visible: boolean('visible').notNull().default(true),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
});

// ── Audit Log ──────────────────────────────────────────
// Append-only record of admin actions for accountability + debugging.
export const auditEvent = pgTable('audit_event', {
    id: serial('id').primaryKey(),
    actorId: text('actor_id'),
    actorUsername: text('actor_username'),
    action: text('action').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    payload: jsonb('payload'),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    entityIdx: index('audit_event_entity_idx').on(t.entityType, t.entityId),
    createdIdx: index('audit_event_created_idx').on(t.createdAt)
}));

// ── Discovery ──────────────────────────────────────────
export const discoverySection = pgTable('discovery_section', {
	id: serial('id').primaryKey(),
	name: text('name').notNull(),
	slug: text('slug').notNull().unique(),
	description: text('description'),
	position: integer('position').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
});

export const discoveryTag = pgTable('discovery_tag', {
	id: serial('id').primaryKey(),
	name: text('name').notNull().unique(),
	slug: text('slug').notNull().unique()
});

export const discoveryItem = pgTable('discovery_item', {
	id: serial('id').primaryKey(),
	sectionId: integer('section_id').notNull().references(() => discoverySection.id, { onDelete: 'cascade' }),
	title: text('title').notNull(),
	description: text('description'),
	notes: text('notes'),
	mediaType: text('media_type').notNull(),
	imageUrl: text('image_url'),
	thumbnailUrl: text('thumbnail_url'),
	previewUrl: text('preview_url'),
	youtubeId: text('youtube_id'),
	videoAssetId: text('video_asset_id').references(() => videoAsset.id, { onDelete: 'set null' }),
	sourceUrl: text('source_url'),
	creatorName: text('creator_name'),
	creatorUrl: text('creator_url'),
	position: integer('position').notNull().default(0),
	visible: boolean('visible').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
});

export const discoveryItemImage = pgTable('discovery_item_image', {
	id: serial('id').primaryKey(),
	itemId: integer('item_id').notNull().references(() => discoveryItem.id, { onDelete: 'cascade' }),
	imageUrl: text('image_url').notNull(),
	thumbnailUrl: text('thumbnail_url'),
	position: integer('position').notNull().default(0)
});

export const discoveryItemTag = pgTable('discovery_item_tag', {
	itemId: integer('item_id').notNull().references(() => discoveryItem.id, { onDelete: 'cascade' }),
	tagId: integer('tag_id').notNull().references(() => discoveryTag.id, { onDelete: 'cascade' })
});

// ── Client Balances ────────────────────────────────────
export const balance = pgTable('balance', {
    id: text('id').primaryKey(),
    shortId: text('short_id').notNull().unique(),
    pinHash: text('pin_hash').notNull(),
    initialAmount: integer('initial_amount').notNull(),
    paymentDate: timestamp('payment_date', { withTimezone: true, mode: 'date' }).notNull(),
    paymentMethod: text('payment_method').notNull(),
    label: text('label'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    shortIdIdx: index('balance_short_id_idx').on(t.shortId)
}));

export const balanceItem = pgTable('balance_item', {
    id: text('id').primaryKey(),
    balanceId: text('balance_id').notNull().references(() => balance.id, { onDelete: 'cascade' }),
    // When set, this item is a sub-service rendered under the referenced
    // (top-level, parent_id IS NULL) main service.
    parentId: text('parent_id').references(() => balanceItem.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    amount: integer('amount').notNull(),
    type: text('type').notNull(),
    url: text('url'),
    discountPct: integer('discount_pct').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    balanceIdIdx: index('balance_item_balance_id_idx').on(t.balanceId),
    parentIdIdx: index('balance_item_parent_id_idx').on(t.parentId)
}));

// Previous-balance links: which other balances a client can jump to from this one.
export const balancePrevious = pgTable('balance_previous', {
    balanceId: text('balance_id').notNull().references(() => balance.id, { onDelete: 'cascade' }),
    previousId: text('previous_id').notNull().references(() => balance.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    pk: primaryKey({ columns: [t.balanceId, t.previousId] }),
    balanceIdIdx: index('balance_previous_balance_id_idx').on(t.balanceId)
}));

// ── Tool generations ───────────────────────────────────
// One row per card generated with a public tool: a video loaded or exported
// in the tool page, or rendered through the API. client_hash is an HMAC of
// the caller's IP (never the IP itself) so repeat callers can be grouped.
export const cardGeneration = pgTable('card_generation', {
    id: serial('id').primaryKey(),
    tool: text('tool').notNull(),
    source: text('source').notNull(), // tool | api
    action: text('action').notNull(), // load | download | copy | render
    videoId: text('video_id'),
    videoTitle: text('video_title'),
    channelName: text('channel_name'),
    layout: text('layout'),
    format: text('format'),
    clientHash: text('client_hash'),
    referrer: text('referrer'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()
}, (t) => ({
    createdIdx: index('card_generation_created_idx').on(t.createdAt),
    videoIdx: index('card_generation_video_idx').on(t.videoId)
}));

// ── Types ──────────────────────────────────────────────
export type Session = typeof session.$inferSelect;
export type User = typeof user.$inferSelect;
export type VideoAsset = typeof videoAsset.$inferSelect;
export type Artwork = typeof artwork.$inferSelect;
export type ArtworkImage = typeof artworkImage.$inferSelect;
export type CaseStudy = typeof caseStudy.$inferSelect;
export type Tag = typeof tag.$inferSelect;
export type Category = typeof category.$inferSelect;
export type Subcategory = typeof subcategory.$inferSelect;
export type SlugRedirect = typeof slugRedirect.$inferSelect;
export type Service = typeof service.$inferSelect;
export type AuditEvent = typeof auditEvent.$inferSelect;
export type DiscoverySection = typeof discoverySection.$inferSelect;
export type DiscoveryTag = typeof discoveryTag.$inferSelect;
export type DiscoveryItem = typeof discoveryItem.$inferSelect;
export type DiscoveryItemImage = typeof discoveryItemImage.$inferSelect;
export type Balance = typeof balance.$inferSelect;
export type BalanceInsert = typeof balance.$inferInsert;
export type BalanceItem = typeof balanceItem.$inferSelect;
export type BalanceItemInsert = typeof balanceItem.$inferInsert;
export type BalancePrevious = typeof balancePrevious.$inferSelect;
