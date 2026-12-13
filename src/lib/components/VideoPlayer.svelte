<script>
	// Player for uploaded videos (HLS, several qualities).
	//
	// On Auto it measures the connection and the player's size and picks the
	// quality itself, switching between segments without a pause. The viewer can
	// pick one by hand; when Auto settles below the best one, it says so.
	//
	// hls.js does the work where it can. iPhones play HLS natively instead: they
	// do their own Auto, and picking a quality loads that quality's own playlist.
	import { onMount } from 'svelte';
	import { fmtDuration, nominalQuality, qualityLabel, qualityName, qualityTag } from '$lib/data/video.js';

	let {
		/** From publicVideo() on the server: { src, poster, duration, width, height, qualities } */
		video,
		title = '',
		autoplay = false
	} = $props();

	const AUTO = -1;
	const HINT_MS = 9000;
	const VOLUME_KEY = 'player-volume';
	const SPEED_KEY = 'player-bandwidth';

	let root;
	let el;
	let hls = null;
	let idleTimer, hintTimer, stallTimer;
	let resume = null; // where to continue after a native quality switch

	let started = $state(false);
	let paused = $state(true);
	let ended = $state(false);
	let waiting = $state(false);
	let time = $state(0);
	let length = $state(0);
	let buffered = $state([]); // [{ from, to }] in percent
	let volume = $state(1);
	let muted = $state(false);
	let rate = $state(1);
	let fullscreen = $state(false);
	let idle = $state(false);
	let menuOpen = $state(false);
	let failed = $state(false);
	let hover = $state(null); // { x: percent, t: seconds } over the seek bar
	let seeking = $state(false);

	let chosen = $state(AUTO); // quality the viewer asked for, or AUTO
	let playing = $state(0); // quality on screen right now
	let hint = $state(null); // 'better' | 'slow' | null
	let hinted = false;
	let slowLink = $state(false);

	let qualities = $derived([...video.qualities].sort((a, b) => b - a));
	let best = $derived(qualities[0] ?? 0);
	let switching = $derived(chosen !== AUTO && playing !== chosen && !failed);
	let duration = $derived(length || video.duration || 0);
	let canPip = $state(false);

	/** This quality's own playlist, next to the master one. */
	const variantUrl = (q) => video.src.replace(/[^/]+$/, `${q}/index.m3u8`);
	const track = (name, data) => window.umami?.track(name, { title, ...data });

	onMount(() => {
		const saved = recall(VOLUME_KEY);
		if (saved) { el.volume = saved.volume; el.muted = saved.muted; }
		canPip = !!document.pictureInPictureEnabled;
		root.focus({ preventScroll: true });

		let gone = false;
		let resize;
		load().then(() => { if (!gone && autoplay) play(); });
		const onFullscreen = () => { fullscreen = !!(document.fullscreenElement ?? document.webkitFullscreenElement); };
		document.addEventListener('fullscreenchange', onFullscreen);
		document.addEventListener('webkitfullscreenchange', onFullscreen);
		return () => {
			gone = true;
			[idleTimer, hintTimer, stallTimer].forEach(clearTimeout);
			document.removeEventListener('fullscreenchange', onFullscreen);
			document.removeEventListener('webkitfullscreenchange', onFullscreen);
			resize?.disconnect();
			if (started && hls) remember(SPEED_KEY, Math.round(hls.bandwidthEstimate));
			hls?.destroy();
			hls = null;
		};

		async function load() {
			const { default: Hls } = await import('hls.js/light');
			if (gone) return;
			if (!Hls.isSupported()) {
				if (el.canPlayType('application/vnd.apple.mpegurl')) el.src = video.src;
				else failed = true;
				return;
			}
			hls = new Hls({
				// First guess at the connection: the last video's, the browser's, or an average one.
				abrEwmaDefaultEstimate: recall(SPEED_KEY) ?? (navigator.connection?.downlink * 1e6 || 6_000_000),
				maxBufferLength: 30,
				maxMaxBufferLength: 90,
				maxBufferSize: 150 * 1024 * 1024,
				backBufferLength: 60
			});
			hls.on(Hls.Events.MANIFEST_PARSED, capAuto);
			resize = new ResizeObserver(capAuto);
			resize.observe(el);
			let recoveries = 0;
			hls.on(Hls.Events.LEVEL_SWITCHED, (_, { level }) => setPlaying(levelQuality(hls.levels[level])));
			hls.on(Hls.Events.ERROR, (_, { fatal, type }) => {
				if (!fatal) return;
				if (type === Hls.ErrorTypes.MEDIA_ERROR && recoveries++ < 2) hls.recoverMediaError();
				else failed = true;
			});
			hls.loadSource(video.src);
			hls.attachMedia(el);
		}
	});

	// The encoder names qualities; levels only carry a size. Nearest one wins.
	function levelQuality({ width, height }) {
		const n = nominalQuality(width, height);
		return qualities.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a), qualities[0]);
	}

	const levelOf = (q) => hls.levels.findIndex((l) => levelQuality(l) === q);

	/**
	 * Auto loads what the player can show plus a little, not more: 4K in a small
	 * box only burns data. Going fullscreen raises the limit.
	 */
	function capAuto() {
		if (!hls?.levels.length || !el.clientWidth) return;
		const k = Math.min(el.clientWidth / video.width, el.clientHeight / video.height);
		const shown = nominalQuality(video.width * k, video.height * k) * Math.max(1.2, devicePixelRatio);
		const enough = qualities.filter((q) => q >= shown);
		hls.autoLevelCapping = levelOf(enough.length ? Math.min(...enough) : best);
	}

	function recall(key) {
		try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
	}
	function remember(key, value) {
		try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
	}

	function setPlaying(q) {
		playing = q;
		if (q === chosen && hint === 'better') hint = null;
	}

	function pick(q, from = 'menu') {
		chosen = q;
		hint = null;
		hinted = true;
		closeMenu();
		track('video-quality', { quality: q === AUTO ? 'auto' : qualityLabel(q), from });
		if (hls) {
			// Someone who picks a quality wants to see it now; Auto can take over from the
			// next segment on, unless playback is stuck already.
			if (q !== AUTO) hls.currentLevel = levelOf(q);
			else if (waiting) hls.currentLevel = -1;
			else hls.nextLevel = -1;
		} else {
			// A new source starts from zero. Phones only load it once told to play, so
			// that comes first; onMetadata then returns to the same spot.
			resume ??= { at: el.currentTime, playing: !el.paused };
			el.src = q === AUTO ? video.src : variantUrl(q);
			if (resume.playing) play();
		}
	}

	/** The button that was clicked is gone now; keep the keyboard shortcuts working. */
	function closeMenu() {
		menuOpen = false;
		root.focus({ preventScroll: true });
	}

	function showHint(kind) {
		// Is Auto holding back because of the connection, or just the player's size?
		const needs = hls?.levels[levelOf(best)]?.bitrate ?? 0;
		slowLink = !!hls && hls.bandwidthEstimate < needs;
		hint = kind;
		clearTimeout(hintTimer);
		hintTimer = setTimeout(() => { hint = null; }, HINT_MS);
	}

	// ── Media events ──
	function onPlaying() {
		started = true;
		waiting = false;
		clearTimeout(stallTimer);
		wake();
		// Give Auto a moment to climb before suggesting anything.
		if (!hinted && best > 720) {
			hinted = true;
			hintTimer = setTimeout(() => { if (chosen === AUTO && playing && playing < best) showHint('better'); }, 5000);
		}
	}

	function onWaiting() {
		if (ended) return;
		waiting = true;
		clearTimeout(stallTimer);
		if (chosen !== AUTO && started) stallTimer = setTimeout(() => showHint('slow'), 4000);
	}

	function readBuffer() {
		const d = el.duration;
		if (!d) return;
		buffered = Array.from({ length: el.buffered.length }, (_, i) => ({
			from: (el.buffered.start(i) / d) * 100,
			to: (el.buffered.end(i) / d) * 100
		}));
	}

	function onMetadata() {
		if (!resume) return;
		el.currentTime = resume.at;
		resume = null;
	}

	function onResize() {
		// Native playback has no switch event; the frame size tells the quality.
		if (!hls && el.videoWidth) setPlaying(levelQuality({ width: el.videoWidth, height: el.videoHeight }));
	}

	/** Seconds into the video, for pages that need the current frame. */
	export const position = () => el?.currentTime ?? 0;

	// ── Controls ──
	const play = () => el?.play().catch(() => { /* autoplay refused: the big button stays */ });
	const toggle = () => (el.paused ? play() : el.pause());

	function seek(t) {
		el.currentTime = Math.min(Math.max(0, t), duration);
		time = el.currentTime;
	}

	function setVolume(v) {
		el.volume = Math.min(1, Math.max(0, v));
		el.muted = el.volume === 0;
	}

	function onVolume() {
		volume = el.volume;
		muted = el.muted;
		remember(VOLUME_KEY, { volume, muted });
	}

	function toggleFullscreen() {
		if (document.fullscreenElement ?? document.webkitFullscreenElement) {
			(document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
		} else if (root.requestFullscreen) root.requestFullscreen();
		else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
		else el.webkitEnterFullscreen?.(); // iPhone: only the video itself can
	}

	function togglePip() {
		if (document.pictureInPictureElement) document.exitPictureInPicture();
		else el.requestPictureInPicture().catch(() => {});
	}

	function setRate(r) {
		rate = r;
		el.playbackRate = r;
		closeMenu();
	}

	function retry() {
		failed = false;
		const at = time;
		if (hls) {
			hls.loadSource(video.src);
			hls.startLoad(at);
		} else el.load();
		play();
	}

	/** Show the controls, and hide them again after a moment of playback. */
	function wake() {
		idle = false;
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => { if (!el?.paused && !menuOpen && !seeking) idle = true; }, 2600);
	}

	// Touch: the first tap shows the controls, the next one pauses.
	let touched = false;
	function onSurfaceClick() {
		if (menuOpen) { menuOpen = false; return; }
		if (touched && idle) return wake();
		wake();
		toggle();
	}

	function onKey(e) {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (e.key === 'Escape' && menuOpen) {
			closeMenu();
			e.stopPropagation(); // don't close the lightbox too
			return;
		}
		// Focused buttons keep Space and Enter; the volume slider keeps its arrows.
		const onButton = e.target.closest?.('button');
		const onRange = e.target.matches?.('.vol');
		const keys = {
			' ': () => !onButton && toggle(),
			k: toggle,
			ArrowLeft: () => !onRange && seek(time - 5),
			ArrowRight: () => !onRange && seek(time + 5),
			j: () => seek(time - 10),
			l: () => seek(time + 10),
			ArrowUp: () => !menuOpen && !onRange && setVolume(el.volume + 0.1),
			ArrowDown: () => !menuOpen && !onRange && setVolume(el.volume - 0.1),
			m: () => { el.muted = !el.muted; },
			f: toggleFullscreen
		};
		const act = keys[e.key.length === 1 ? e.key.toLowerCase() : e.key];
		if (!act || act() === false) return;
		e.preventDefault();
		e.stopPropagation();
		wake();
	}

	function onSeekHover(e) {
		const r = e.currentTarget.getBoundingClientRect();
		const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
		hover = { x: x * 100, t: x * duration };
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class="player"
	class:idle={idle && !paused}
	class:started
	bind:this={root}
	role="region"
	aria-label="Video player{title ? `: ${title}` : ''}"
	tabindex="0"
	style:aspect-ratio="{video.width} / {video.height}"
	style:--ar={video.width / video.height}
	onkeydown={onKey}
	onpointermove={wake}
	onpointerdown={(e) => { touched = e.pointerType === 'touch'; }}
	onfocusin={wake}
	onpointerleave={() => { if (!paused && !menuOpen) idle = true; }}
>
	<!-- svelte-ignore a11y_media_has_caption -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<video
		bind:this={el}
		poster={video.poster}
		playsinline
		preload="metadata"
		onclick={onSurfaceClick}
		ondblclick={toggleFullscreen}
		onplay={() => { paused = false; ended = false; }}
		onpause={() => { paused = true; idle = false; }}
		onplaying={onPlaying}
		onwaiting={onWaiting}
		oncanplay={() => { waiting = false; clearTimeout(stallTimer); }}
		onended={() => { ended = true; track('video-finished'); }}
		ontimeupdate={() => { if (!seeking) time = el.currentTime; readBuffer(); }}
		onprogress={readBuffer}
		ondurationchange={() => { if (Number.isFinite(el.duration)) length = el.duration; }}
		onvolumechange={onVolume}
		onloadedmetadata={onMetadata}
		onresize={onResize}
		onerror={() => { if (!hls) failed = true; }}
	></video>

	{#if failed}
		<div class="center message" role="alert">
			<p>The video couldn't be loaded.</p>
			<button type="button" class="pill-btn" onclick={retry}>Try again</button>
		</div>
	{:else if waiting || switching && paused}
		<div class="center spinner" role="status" aria-label="Buffering"></div>
	{:else if !started || ended}
		<button type="button" class="center big-play" onclick={toggle} aria-label={ended ? 'Play again' : 'Play'}>
			<i class="fa-solid {ended ? 'fa-rotate-right' : 'fa-play'}"></i>
		</button>
	{/if}

	<div class="bottom">
		{#if hint}
			<div class="hint" role="status">
				{#if hint === 'better'}
					<span>Playing in {qualityName(playing)}{slowLink ? ' to suit your connection' : ''}. <b>{qualityName(best)} is available.</b></span>
					<button type="button" class="pill-btn" onclick={() => pick(best, 'hint')}>Watch in {qualityName(best)}</button>
				{:else}
					<span>Your connection is slow for {qualityName(chosen)}.</span>
					<button type="button" class="pill-btn" onclick={() => pick(AUTO, 'hint')}>Back to Auto</button>
				{/if}
				<button type="button" class="hint-close" onclick={() => { hint = null; closeMenu(); }} aria-label="Dismiss"><i class="fa-solid fa-xmark"></i></button>
			</div>
		{/if}

		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="seek" onpointermove={onSeekHover} onpointerleave={() => { hover = null; }}>
			<div class="bar">
				{#each buffered as b}<span class="buf" style="left: {b.from}%; width: {b.to - b.from}%"></span>{/each}
				<span class="done" style="width: {duration ? (time / duration) * 100 : 0}%"></span>
			</div>
			{#if hover}<span class="tip" style="left: {hover.x}%">{fmtDuration(hover.t)}</span>{/if}
			<input
				type="range"
				min="0"
				max={duration || 1}
				step="any"
				value={time}
				aria-label="Seek"
				aria-valuetext="{fmtDuration(time)} of {fmtDuration(duration)}"
				oninput={(e) => { seeking = true; time = Number(e.currentTarget.value); }}
				onchange={(e) => { seeking = false; seek(Number(e.currentTarget.value)); }}
			/>
		</div>

		<div class="row">
			<button type="button" class="ctl" onclick={toggle} aria-label={paused ? 'Play' : 'Pause'}>
				<i class="fa-solid {paused ? 'fa-play' : 'fa-pause'}"></i>
			</button>
			<div class="volume">
				<button type="button" class="ctl" onclick={() => { el.muted = !el.muted; }} aria-label={muted ? 'Unmute' : 'Mute'}>
					<i class="fa-solid {muted || volume === 0 ? 'fa-volume-xmark' : volume < 0.5 ? 'fa-volume-low' : 'fa-volume-high'}"></i>
				</button>
				<input
					class="vol" type="range" min="0" max="1" step="0.05" value={muted ? 0 : volume} aria-label="Volume"
					style="--fill: {(muted ? 0 : volume) * 100}%"
					oninput={(e) => setVolume(Number(e.currentTarget.value))}
				/>
			</div>
			<span class="time">{fmtDuration(time)} / {fmtDuration(duration)}</span>

			<div class="menu-wrap">
				<button
					type="button" class="ctl quality" onclick={() => { menuOpen = !menuOpen; wake(); }}
					aria-haspopup="true" aria-expanded={menuOpen} aria-label="Quality and speed"
				>
					<i class="fa-solid fa-gear"></i>
					<span>
						{#if switching}Switching to {qualityName(chosen)}…
						{:else if chosen !== AUTO}{qualityName(chosen)}
						{:else}Auto{playing ? ` ${qualityName(playing)}` : ''}{/if}
					</span>
					{#if chosen === AUTO && playing && playing < best && best >= 2160}<em>4K</em>{/if}
				</button>
				{#if menuOpen}
					<div class="menu">
						<p>Quality</p>
						<button type="button" aria-pressed={chosen === AUTO} onclick={() => pick(AUTO)}>
							<i class="fa-solid fa-check" aria-hidden="true"></i>
							Auto {#if chosen === AUTO && playing}<small>{qualityLabel(playing)} now</small>{/if}
						</button>
						{#each qualities as q}
							<button type="button" aria-pressed={chosen === q} onclick={() => pick(q)}>
								<i class="fa-solid fa-check" aria-hidden="true"></i>
								{qualityLabel(q)}
								{#if qualityTag(q)}<em class:plain={q < 2160}>{qualityTag(q)}</em>{/if}
							</button>
						{/each}
						<p>Speed</p>
						<div class="speeds">
							{#each [0.5, 1, 1.5, 2] as r}
								<button type="button" aria-pressed={rate === r} onclick={() => setRate(r)}>{r}×</button>
							{/each}
						</div>
					</div>
				{/if}
			</div>
			{#if canPip}
				<button type="button" class="ctl pip" onclick={togglePip} aria-label="Picture in picture"><i class="fa-solid fa-window-restore"></i></button>
			{/if}
			<button type="button" class="ctl" onclick={toggleFullscreen} aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
				<i class="fa-solid {fullscreen ? 'fa-compress' : 'fa-expand'}"></i>
			</button>
		</div>
	</div>
</div>

<style>
	.player {
		position: relative;
		width: 100%;
		max-height: 100%;
		overflow: hidden;
		border-radius: inherit;
		background: #000;
		color: #fff;
		font-family: var(--font-body);
		text-align: left;
		-webkit-user-select: none;
		user-select: none;
		container-type: inline-size;
	}
	.player:focus { outline: none; }
	.player:focus-visible { box-shadow: inset 0 0 0 2px var(--color-accent); }
	.player.idle { cursor: none; }
	video { display: block; width: 100%; height: 100%; object-fit: contain; }
	button { font: inherit; color: inherit; cursor: pointer; }
	button:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }

	/* ── Centre: play, buffering, error ── */
	.center { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
	.big-play {
		display: grid;
		place-items: center;
		width: 4.5rem;
		height: 4.5rem;
		border: none;
		border-radius: 50%;
		background: var(--color-accent);
		font-size: 1.4rem;
		transition: transform 0.2s;
	}
	.big-play:hover { transform: translate(-50%, -50%) scale(1.06); }
	.big-play .fa-play { margin-left: 0.2rem; }
	.spinner {
		width: 3.2rem;
		height: 3.2rem;
		margin: -1.6rem 0 0 -1.6rem;
		border: 3px solid rgba(255, 255, 255, 0.25);
		border-top-color: #fff;
		border-radius: 50%;
		transform: none;
		animation: spin 0.8s linear infinite;
		pointer-events: none;
	}
	@keyframes spin { to { transform: rotate(360deg); } }
	.message { padding: 1rem 1.5rem; border-radius: 10px; background: rgba(0, 0, 0, 0.75); text-align: center; }
	.message p { margin: 0 0 0.75rem; }

	/* ── Control bar ── */
	.bottom {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		padding: 3rem 0.9rem 0.5rem;
		background: linear-gradient(to top, rgba(0, 0, 0, 0.8), transparent);
		opacity: 0;
		transition: opacity 0.25s;
		pointer-events: none;
	}
	.started .bottom { opacity: 1; }
	.started .bottom > * { pointer-events: auto; }
	.idle .bottom { opacity: 0; }
	.idle .bottom > * { pointer-events: none; }
	/* The hint has its own timer, so it outlives the rest of the bar. */
	.idle .bottom:has(.hint) { opacity: 1; background: none; }
	.idle .bottom:has(.hint) > :not(.hint) { opacity: 0; }
	.idle .bottom .hint { pointer-events: auto; }

	.seek { position: relative; display: flex; align-items: center; height: 18px; }
	.bar { position: absolute; left: 0; right: 0; height: 4px; overflow: hidden; border-radius: 999px; background: rgba(255, 255, 255, 0.22); transition: height 0.15s; }
	.seek:hover .bar { height: 6px; }
	.bar span { position: absolute; top: 0; bottom: 0; }
	.buf { background: rgba(255, 255, 255, 0.35); }
	.done { left: 0; background: var(--color-accent); }
	.seek input { position: relative; width: 100%; height: 100%; margin: 0; background: none; -webkit-appearance: none; appearance: none; cursor: pointer; }
	.seek input:focus-visible { outline: 2px solid #fff; border-radius: 4px; }
	.seek input::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; border: none; border-radius: 50%; background: #fff; }
	.seek input::-moz-range-thumb { width: 14px; height: 14px; border: none; border-radius: 50%; background: #fff; }
	.tip {
		position: absolute;
		bottom: 100%;
		padding: 0.1rem 0.45rem;
		border-radius: 4px;
		background: rgba(0, 0, 0, 0.85);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		transform: translateX(-50%);
		pointer-events: none;
	}

	.row { display: flex; align-items: center; gap: 0.15rem; }
	.ctl {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.45rem;
		min-width: 2.4rem;
		height: 2.4rem;
		padding: 0 0.5rem;
		border: none;
		border-radius: 6px;
		background: none;
		font-size: 0.95rem;
	}
	.ctl:hover { background: rgba(255, 255, 255, 0.14); }
	.pip { font-size: 0.8rem; }
	.volume { display: flex; align-items: center; }
	.vol {
		width: 72px;
		height: 4px;
		margin: 0 0.5rem 0 0;
		border-radius: 999px;
		background: linear-gradient(90deg, #fff var(--fill), rgba(255, 255, 255, 0.25) var(--fill));
		-webkit-appearance: none;
		appearance: none;
		cursor: pointer;
	}
	.vol::-webkit-slider-thumb { -webkit-appearance: none; width: 12px; height: 12px; border: none; border-radius: 50%; background: #fff; }
	.vol::-moz-range-thumb { width: 12px; height: 12px; border: none; border-radius: 50%; background: #fff; }
	.time { margin-right: auto; font-size: 0.8rem; font-variant-numeric: tabular-nums; white-space: nowrap; }

	/* ── Quality menu ── */
	.menu-wrap { position: relative; }
	.quality span { font-size: 0.8rem; font-weight: 600; white-space: nowrap; }
	em {
		padding: 0.05rem 0.3rem;
		border-radius: 3px;
		background: var(--color-accent);
		font-size: 0.62rem;
		font-style: normal;
		font-weight: 700;
		line-height: 1.4;
	}
	em.plain { background: rgba(255, 255, 255, 0.16); }
	.menu {
		position: absolute;
		right: 0;
		bottom: calc(100% + 0.5rem);
		width: 190px;
		/* Fits above the buttons of any player size, by scrolling. */
		max-height: 220px;
		max-height: min(340px, calc(100cqw / var(--ar) - 4rem));
		overflow-y: auto;
		padding: 0.4rem;
		border: 1px solid rgba(255, 255, 255, 0.14);
		border-radius: 10px;
		background: rgba(14, 14, 14, 0.95);
	}
	.menu p { margin: 0.35rem 0.5rem 0.25rem; color: rgba(255, 255, 255, 0.55); font-size: 0.72rem; }
	.menu button {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		padding: 0.42rem 0.5rem;
		border: none;
		border-radius: 6px;
		background: none;
		font-size: 0.85rem;
	}
	.menu button:hover { background: rgba(255, 255, 255, 0.1); }
	.menu button i { visibility: hidden; font-size: 0.7rem; }
	.menu button[aria-pressed='true'] { font-weight: 700; }
	.menu button[aria-pressed='true'] i { visibility: visible; color: var(--color-accent); }
	.menu small { margin-left: auto; color: rgba(255, 255, 255, 0.55); font-weight: 400; }
	.speeds { display: flex; }
	.menu .speeds button { justify-content: center; padding: 0.42rem 0; }
	.menu .speeds button[aria-pressed='true'] { background: rgba(255, 255, 255, 0.14); }

	/* ── "4K is available" ── */
	.hint {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		width: fit-content;
		max-width: 100%;
		margin: 0 0 0.6rem auto;
		padding: 0.45rem 0.45rem 0.45rem 0.9rem;
		border: 1px solid rgba(255, 255, 255, 0.14);
		border-radius: 10px;
		background: rgba(14, 14, 14, 0.92);
		font-size: 0.83rem;
	}
	.pill-btn {
		flex-shrink: 0;
		padding: 0.45rem 0.85rem;
		border: none;
		border-radius: 6px;
		background: var(--color-accent);
		font-size: 0.83rem;
		font-weight: 600;
	}
	.pill-btn:hover { background: #ff4a40; }
	.hint-close { padding: 0.4rem 0.5rem; border: none; background: none; opacity: 0.7; }
	.hint-close:hover { opacity: 1; }

	@container (max-width: 520px) {
		.bottom { padding: 2rem 0.5rem 0.25rem; }
		.vol, .pip { display: none; }
		.hint { font-size: 0.76rem; gap: 0.5rem; }
		.big-play { width: 3.6rem; height: 3.6rem; font-size: 1.1rem; }
	}
	@media (prefers-reduced-motion: reduce) {
		.bottom, .big-play { transition: none; }
		.spinner { animation-duration: 2s; }
	}
</style>
