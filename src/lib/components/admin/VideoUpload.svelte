<script>
	// Upload panel for a video of any size. Picking a file starts the upload
	// right away; the form then only carries the video's id. Encoding goes on
	// in the background, so the entry can be saved while it's still running.
	import { onDestroy } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { fmtBytes, fmtDuration, qualityName } from '$lib/data/video.js';
	import { uploadVideo, videoApi } from './upload-video.js';

	let {
		/** Existing video when editing. */
		initial = null,
		/** True when the form can be saved with this video. */
		ready = $bindable(false),
		/** True while a file is selected or uploading. */
		active = $bindable(false)
	} = $props();

	// svelte-ignore state_referenced_locally
	let video = $state(initial);
	let file = $state(null);
	let sent = $state(0);
	let speed = $state(0); // bytes/s, smoothed
	let error = $state('');
	let dragOver = $state(false);
	let abort = null;
	let uploadId = null;

	let uploading = $derived(!!file);
	let percent = $derived(file ? Math.floor((sent / file.size) * 100) : 0);
	let eta = $derived(speed > 0 && file ? (file.size - sent) / speed : 0);
	let working = $derived(!!video && ['preparing', 'queued', 'processing'].includes(video.status));

	$effect(() => { ready = !uploading && !!video?.posterUrl && video.status !== 'failed'; });
	$effect(() => { active = uploading || !!video; });

	/** Start with this file. Also called by pages that have their own drop zone. */
	export async function start(picked) {
		if (!picked || uploading) return;
		const replaced = video;
		error = '';
		file = picked;
		sent = 0;
		speed = 0;
		abort = new AbortController();
		let last = { at: performance.now(), sent: 0 };
		const timer = setInterval(() => {
			const now = performance.now();
			const rate = Math.max(0, sent - last.sent) / ((now - last.at) / 1000);
			speed = speed ? speed * 0.8 + rate * 0.2 : rate;
			last = { at: now, sent };
		}, 1000);
		try {
			video = await uploadVideo(picked, {
				signal: abort.signal,
				onStart: (id) => { uploadId = id; },
				onProgress: (n) => { sent = n; }
			});
			// One uploaded in this form and then swapped for another is of no use any more.
			if (replaced && replaced.id !== initial?.id) discard(replaced.id);
		} catch (e) {
			if (e.name !== 'AbortError') error = e.message;
			if (uploadId) discard(uploadId);
		} finally {
			clearInterval(timer);
			uploadId = null;
			file = null;
		}
	}

	const discard = (id) => videoApi(`/${id}`, 'DELETE').catch(() => { /* the server sweeps leftovers */ });

	/** Back to the video the entry already has, if any. */
	function remove() {
		if (video && video.id !== initial?.id) discard(video.id);
		video = video?.id === initial?.id ? null : initial;
		error = '';
	}

	async function retry() {
		try { video = await videoApi(`/${video.id}`, 'POST', { action: 'retry' }); }
		catch (e) { error = e.message; }
	}

	// Follow the encoding.
	$effect(() => {
		if (!working) return;
		const id = video.id;
		const timer = setInterval(async () => {
			const latest = await videoApi(`/${id}`).catch(() => null);
			if (latest && video?.id === id) video = latest;
		}, 2000);
		return () => clearInterval(timer);
	});

	beforeNavigate((nav) => {
		if (!uploading) return;
		if (nav.type === 'leave' || !confirm('The video is still uploading. Leave and cancel it?')) nav.cancel();
	});
	onDestroy(() => abort?.abort());

	function handleDrop(e) {
		e.preventDefault();
		dragOver = false;
		start(e.dataTransfer.files[0]);
	}

	const size = (v) => (v.width ? `${v.width}×${v.height}` : '');
	let statusText = $derived.by(() => {
		if (!video) return '';
		if (video.status === 'preparing') return 'Reading the video…';
		if (video.status === 'queued') return 'Waiting for its turn to be encoded…';
		if (video.status === 'failed') return `Encoding failed: ${video.error}`;
		if (video.status === 'ready') return `Ready in ${video.qualities.map(qualityName).join(', ')}`;
		return video.qualities.length
			? `Playable in up to ${qualityName(video.qualities[0])}, higher qualities on the way… ${video.progress}%`
			: `Making the smaller versions… ${video.progress}%`;
	});
</script>

{#snippet picker(label)}
	<label class="browse">
		{label}
		<input
			type="file"
			accept="video/*,.mov,.mkv,.mxf,.avi,.mts,.m2ts"
			onchange={(e) => { start(e.currentTarget.files[0]); e.currentTarget.value = ''; }}
		/>
	</label>
{/snippet}

<input type="hidden" name="video_asset_id" value={uploading ? '' : (video?.id ?? '')} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="box"
	class:drag-over={dragOver}
	class:filled={uploading || video}
	ondragover={(e) => { e.preventDefault(); dragOver = true; }}
	ondragleave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) dragOver = false; }}
	ondrop={handleDrop}
>
	{#if uploading}
		<div class="head">
			<i class="fa-solid fa-film thumb-icon" aria-hidden="true"></i>
			<div class="info">
				<span class="name">{file.name}</span>
				<span class="meta">
					{fmtBytes(sent)} of {fmtBytes(file.size)}{speed > 0 ? ` · ${fmtBytes(speed)}/s` : ''}{eta > 1 ? ` · ${fmtDuration(eta)} left` : ''}
				</span>
			</div>
			<button type="button" class="text-btn" onclick={() => abort.abort()}>Cancel</button>
		</div>
		<progress max="100" value={percent} aria-label="Upload progress"></progress>
		<p class="status">{percent < 100 ? `Uploading ${percent}%. Keep this page open.` : 'Finishing the upload…'}</p>
	{:else if video}
		<div class="head">
			{#if video.posterUrl}
				<img src={video.posterUrl} alt="" />
			{:else}
				<i class="fa-solid fa-film thumb-icon" aria-hidden="true"></i>
			{/if}
			<div class="info">
				<span class="name">{video.filename}</span>
				<span class="meta">{[fmtBytes(video.size), size(video), video.duration ? fmtDuration(video.duration) : ''].filter(Boolean).join(' · ')}</span>
			</div>
			{#if video.status === 'failed'}<button type="button" class="text-btn" onclick={retry}>Try again</button>{/if}
			<button type="button" class="text-btn" onclick={remove}>{initial && video.id !== initial.id ? 'Undo' : 'Remove'}</button>
		</div>
		{#if working}
			<progress max="100" value={video.status === 'processing' ? video.progress : undefined} aria-label="Encoding progress"></progress>
		{/if}
		<p class="status" class:bad={video.status === 'failed'} class:good={video.status === 'ready'}>{statusText}</p>
		{#if working && video.posterUrl}
			<p class="status">You can save and close this page. It shows up on the site by itself once it can be played.</p>
		{/if}
		{@render picker('Replace')}
	{:else}
		<i class="fa-solid fa-film big-icon" aria-hidden="true"></i>
		<p class="lead">Drag & drop a video here</p>
		{@render picker('Browse files')}
		<p class="status">Any size, 4K included. MP4, MOV, MKV, WebM and most other formats.</p>
	{/if}
	{#if error}<p class="status bad" role="alert">{error}</p>{/if}
</div>

<style>
	.box {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.6rem;
		padding: 2rem;
		border: 2px dashed rgba(255, 255, 255, 0.15);
		border-radius: 0.75rem;
		background: rgba(255, 255, 255, 0.02);
		transition: border-color 0.2s, background 0.2s;
	}
	.box.filled { align-items: stretch; padding: 1rem; border-style: solid; border-width: 1px; }
	.box.drag-over { border-color: #ff3333; background: rgba(255, 34, 34, 0.06); }
	.head { display: flex; align-items: center; gap: 0.75rem; }
	.head img, .thumb-icon { flex-shrink: 0; width: 80px; height: 45px; border-radius: 0.3rem; background: #000; object-fit: contain; }
	.thumb-icon { display: grid; place-items: center; background: rgba(255, 255, 255, 0.06); color: rgba(255, 255, 255, 0.4); }
	.info { display: flex; flex: 1; flex-direction: column; min-width: 0; }
	.name { overflow: hidden; color: #fff; font-size: 0.85rem; text-overflow: ellipsis; white-space: nowrap; }
	.meta { color: rgba(255, 255, 255, 0.5); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
	progress { width: 100%; height: 6px; overflow: hidden; border: none; border-radius: 999px; background: rgba(255, 255, 255, 0.1); accent-color: #ff2b1f; }
	progress::-webkit-progress-bar { background: rgba(255, 255, 255, 0.1); }
	progress::-webkit-progress-value { background: #ff2b1f; transition: width 0.3s; }
	progress::-moz-progress-bar { background: #ff2b1f; }
	.big-icon { color: rgba(255, 255, 255, 0.25); font-size: 2rem; }
	.lead { margin: 0; color: rgba(255, 255, 255, 0.6); font-size: 0.95rem; }
	.status { margin: 0; color: rgba(255, 255, 255, 0.55); font-size: 0.8rem; overflow-wrap: anywhere; }
	.status.bad { color: #ff6b6b; }
	.status.good { color: #3ddc84; }
	.browse {
		align-self: center;
		padding: 0.5rem 1.2rem;
		border-radius: 0.5rem;
		background: #ff0000;
		color: #fff;
		font-size: 0.85rem;
		font-weight: 500;
		cursor: pointer;
	}
	.filled .browse { align-self: flex-start; padding: 0.4rem 0.8rem; background: rgba(255, 255, 255, 0.08); font-size: 0.8rem; }
	.browse:hover { opacity: 0.9; }
	.browse:focus-within { outline: 2px solid #fff; outline-offset: 2px; }
	.browse input { position: absolute; width: 1px; height: 1px; opacity: 0; }
	.text-btn {
		flex-shrink: 0;
		padding: 0.35rem 0.6rem;
		border: none;
		border-radius: 0.3rem;
		background: rgba(255, 255, 255, 0.08);
		color: rgba(255, 255, 255, 0.75);
		font: inherit;
		font-size: 0.78rem;
		cursor: pointer;
	}
	.text-btn:hover { background: rgba(255, 255, 255, 0.15); color: #fff; }
</style>
