// Video quality names, shared by the encoder (server) and the player (browser).

/**
 * The "1080" in 1080p. Vertical and ultrawide footage is named after the
 * 16:9 frame it belongs to: 1080×1920 is 1080, 3840×1608 is 2160.
 */
export function nominalQuality(width, height) {
	const long = Math.max(width, height);
	const short = Math.min(width, height);
	return Math.max(short, Math.round((long * 9) / 16));
}

export const qualityLabel = (q) => `${q}p`;

/** Short tag next to a quality: "4K", "HD" or nothing. */
export const qualityTag = (q) => (q >= 2160 ? '4K' : q >= 720 ? 'HD' : '');

/** The name a viewer knows it by: "4K" or "1440p". */
export const qualityName = (q) => (q >= 2160 ? '4K' : qualityLabel(q));

/** 75 → "1:15", 3723 → "1:02:03" */
export function fmtDuration(seconds) {
	const s = Math.max(0, Math.floor(seconds || 0));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const ss = String(s % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function fmtBytes(bytes) {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
	if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
