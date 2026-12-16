<script>
	import { enhance } from '$app/forms';
	import VideoUpload from '$lib/components/admin/VideoUpload.svelte';
	let { data, form } = $props();
	let displayMode = $state(data.artwork.displayMode || 'single');
	let videoSource = $state(data.artwork.videoId ? 'youtube' : 'file');
	let videoReady = $state(false);
	let waitingForVideo = $derived(displayMode === 'video' && videoSource === 'file' && !videoReady);
	let carouselDirection = $state(data.artwork.carouselDirection || 'horizontal');
	let selectedFiles = $state([]);
	let uploading = $state(false);
	let selectedCategory = $state(data.artwork.category || '');

	function handleFileChange(e) {
		const files = Array.from(e.target.files || []);
		if (displayMode === 'single' || displayMode === 'video') {
			selectedFiles = files.slice(0, 1);
		} else {
			selectedFiles = [...selectedFiles, ...files];
		}
	}

	function removeFile(index) {
		selectedFiles = selectedFiles.filter((_, i) => i !== index);
		const dt = new DataTransfer();
		selectedFiles.forEach(f => dt.items.add(f));
		const input = document.querySelector('input[name="images"]');
		if (input) input.files = dt.files;
	}

	function swapFiles(a, b) {
		const arr = [...selectedFiles];
		[arr[a], arr[b]] = [arr[b], arr[a]];
		selectedFiles = arr;
		const dt = new DataTransfer();
		selectedFiles.forEach(f => dt.items.add(f));
		const input = document.querySelector('input[name="images"]');
		if (input) input.files = dt.files;
	}

	let filteredSubs = $derived(
		selectedCategory ? data.subcategories.filter(s => {
			const cat = data.categories.find(c => c.slug === selectedCategory);
			return cat && s.categoryId === cat.id;
		}) : []
	);
</script>

<h1>Edit: {data.artwork.title}</h1>

{#if form?.error}
	<p class="error">{form.error}</p>
{/if}

<form method="POST" enctype="multipart/form-data" use:enhance={() => { uploading = true; return async ({ update }) => { uploading = false; await update(); }; }} class="artwork-form">
	<label>
		Title *
		<input type="text" name="title" defaultValue={data.artwork.title} required />
	</label>

	<label>
		Description
		<textarea name="description" rows="3" defaultValue={data.artwork.description ?? ''}></textarea>
	</label>

	<div class="row">
		<label>
			Category *
			<select name="category" required bind:value={selectedCategory}>
				<option value="">Select…</option>
				{#each data.categories as cat}
					<option value={cat.slug}>{cat.name}</option>
				{/each}
			</select>
		</label>

		<label>
			Subcategory
			<select name="subcategory">
				<option value="">None</option>
				{#each filteredSubs as sub}
					<option value={sub.slug} selected={data.artwork.subcategory === sub.slug}>{sub.name}</option>
				{/each}
			</select>
		</label>
	</div>

	<!-- Display mode -->
	<fieldset class="mode-fieldset">
		<legend>Display Mode</legend>
		<div class="mode-options">
			<label class="mode-option" class:selected={displayMode === 'single'}>
				<input type="radio" name="display_mode" value="single" bind:group={displayMode} />
				<i class="fa-solid fa-image"></i>
				<span>Single</span>
			</label>
			<label class="mode-option" class:selected={displayMode === 'carousel'}>
				<input type="radio" name="display_mode" value="carousel" bind:group={displayMode} />
				<i class="fa-solid fa-images"></i>
				<span>Carousel</span>
			</label>
			<label class="mode-option" class:selected={displayMode === 'before-after'}>
				<input type="radio" name="display_mode" value="before-after" bind:group={displayMode} />
				<i class="fa-solid fa-right-left"></i>
				<span>Before / After</span>
			</label>
			<label class="mode-option" class:selected={displayMode === 'video'}>
				<input type="radio" name="display_mode" value="video" bind:group={displayMode} />
				<i class="fa-solid fa-film"></i>
				<span>Video</span>
			</label>
		</div>
	</fieldset>

	{#if displayMode === 'video'}
		<fieldset class="mode-fieldset">
			<legend>Video source</legend>
			<div class="mode-options">
				<label class="mode-option" class:selected={videoSource === 'file'}>
					<input type="radio" name="video_source" value="file" bind:group={videoSource} />
					<i class="fa-solid fa-cloud-arrow-up"></i>
					<span>Upload a file</span>
				</label>
				<label class="mode-option" class:selected={videoSource === 'youtube'}>
					<input type="radio" name="video_source" value="youtube" bind:group={videoSource} />
					<i class="fa-brands fa-youtube"></i>
					<span>YouTube link</span>
				</label>
			</div>
		</fieldset>
	{/if}

	{#if displayMode === 'video' && videoSource === 'file'}
		<VideoUpload initial={data.video} bind:ready={videoReady} />
	{:else if displayMode === 'video'}
		<label>
			YouTube link *
			<input type="text" name="video_url" required placeholder="https://youtu.be/..." defaultValue="{data.artwork.videoId ? `https://youtu.be/${data.artwork.videoId}` : ''}" />
			<small class="hint">Plays in the My Work lightbox. Upload a new image only to replace the cover.</small>
		</label>
		<label class="toggle-label">
			<input type="checkbox" name="show_views" checked={data.artwork.showViews} />
			Show view count on My Work
		</label>
	{/if}

	{#if displayMode === 'carousel'}
		<fieldset class="mode-fieldset">
			<legend>Carousel Direction</legend>
			<div class="mode-options">
				<label class="mode-option" class:selected={carouselDirection === 'horizontal'}>
					<input type="radio" name="carousel_direction" value="horizontal" bind:group={carouselDirection} />
					<i class="fa-solid fa-arrows-left-right"></i>
					<span>Horizontal</span>
				</label>
				<label class="mode-option" class:selected={carouselDirection === 'vertical'}>
					<input type="radio" name="carousel_direction" value="vertical" bind:group={carouselDirection} />
					<i class="fa-solid fa-arrows-up-down"></i>
					<span>Vertical</span>
				</label>
			</div>
		</fieldset>
	{/if}

	<!-- Current images -->
	{#if data.images.length > 0 && selectedFiles.length === 0}
		<div class="current-images">
			<p class="label-text">Current images ({data.images.length})</p>
			<div class="image-strip">
				{#each data.images as img, i (img.id)}
					<div class="strip-item">
						<img src={img.thumbnailUrl || img.imageUrl} alt="Image {i + 1}" />
						{#if data.artwork.displayMode === 'before-after'}
							<span class="pos-label">{i === 0 ? 'Before' : 'After'}</span>
						{:else if data.images.length > 1}
							<span class="pos-label">#{i + 1}</span>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}

	<!-- New images upload -->
	<label class="file-label">
		{selectedFiles.length > 0 ? 'New images (will replace current)' : 'Replace images (leave empty to keep current)'}
		<input
			type="file"
			name="images"
			accept="image/webp,image/png,image/jpeg,image/gif,image/tiff,image/avif"
			multiple={!['single', 'video'].includes(displayMode)}
			onchange={handleFileChange}
		/>
	</label>

	{#if selectedFiles.length > 0}
		<div class="file-preview-list">
			{#each selectedFiles as file, i (file.name + i)}
				<div class="file-preview-item">
					<img src={URL.createObjectURL(file)} alt={file.name} />
					<div class="file-preview-info">
						<span class="file-name">{file.name}</span>
						<span class="file-size">{(file.size / 1024 / 1024).toFixed(1)} MB</span>
					</div>
					{#if displayMode === 'before-after'}
						<span class="position-badge">{i === 0 ? 'Before' : 'After'}</span>
						{#if selectedFiles.length === 2}
							<button type="button" class="swap-btn" onclick={() => swapFiles(0, 1)} aria-label="Swap before and after">
								<i class="fa-solid fa-right-left"></i>
							</button>
						{/if}
					{:else if displayMode === 'carousel'}
						<span class="position-badge">#{i + 1}</span>
					{/if}
					<button type="button" class="remove-file" onclick={() => removeFile(i)} aria-label="Remove image">
						<i class="fa-solid fa-xmark"></i>
					</button>
				</div>
			{/each}
		</div>
	{/if}

	{#if data.tags.length}
		<fieldset>
			<legend>Tags</legend>
			<div class="tag-grid">
				{#each data.tags as t}
					<label class="tag-check">
						<input type="checkbox" name="tags" value={t.id} checked={data.currentTagIds.includes(t.id)} />
						{t.name}
					</label>
				{/each}
			</div>
		</fieldset>
	{/if}

	<label>
		Case Study
		<select name="case_study_id">
			<option value="">None</option>
			{#each data.caseStudies as cs}
				<option value={cs.id} selected={data.artwork.caseStudyId === cs.id}>{cs.title}</option>
			{/each}
		</select>
	</label>

	<button type="submit" class="btn-cta" disabled={uploading || waitingForVideo}>
		{#if uploading}
			<i class="fa-solid fa-spinner fa-spin"></i> Processing…
		{:else}
			Save Changes
		{/if}
	</button>
</form>

<style>
	.hint { display: block; margin-top: 0.35rem; font-size: 0.75rem; opacity: 0.6; font-weight: 400; }
	.artwork-form {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		max-width: 600px;
		margin-top: 1.5rem;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		font-size: 0.9rem;
		color: rgba(255,255,255,0.7);
	}
	input[type="text"], textarea, select {
		padding: 0.6rem 0.8rem;
		background: rgba(255,255,255,0.08);
		border: 1px solid rgba(255,255,255,0.15);
		border-radius: 0.5rem;
		color: #fff;
		font-size: 1rem;
		font-family: inherit;
	}
	input:focus, textarea:focus, select:focus {
		outline: none;
		border-color: #ff0000;
	}
	select { cursor: pointer; }
	select option { background: #1a1a1a; }
	.row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 1rem;
	}

	/* Mode selector */
	.mode-fieldset {
		border: 1px solid rgba(255,255,255,0.1);
		border-radius: 0.5rem;
		padding: 1rem;
	}
	.mode-options {
		display: flex;
		gap: 0.5rem;
	}
	.mode-option {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.4rem;
		padding: 0.75rem 0.5rem;
		border: 1px solid rgba(255,255,255,0.1);
		border-radius: 0.5rem;
		cursor: pointer;
		transition: all 0.15s;
		text-align: center;
	}
	.mode-option input[type="radio"] { display: none; }
	.mode-option i { font-size: 1.2rem; color: rgba(255,255,255,0.4); }
	.mode-option span { font-size: 0.8rem; }
	.mode-option:hover { border-color: rgba(255,255,255,0.2); }
	.mode-option.selected {
		border-color: #ff2222;
		background: rgba(255,34,34,0.08);
	}
	.mode-option.selected i { color: #ff3333; }

	/* Current images */
	.current-images {
		margin-top: 0.25rem;
	}
	.label-text {
		font-size: 0.85rem;
		color: rgba(255,255,255,0.5);
		margin-bottom: 0.5rem;
	}
	.image-strip {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.strip-item {
		position: relative;
	}
	.strip-item img {
		width: 100px;
		height: 75px;
		object-fit: cover;
		border-radius: 0.4rem;
		border: 1px solid rgba(255,255,255,0.1);
	}
	.pos-label {
		position: absolute;
		bottom: 4px;
		left: 4px;
		font-size: 0.6rem;
		font-weight: 600;
		background: rgba(0,0,0,0.7);
		color: #fff;
		padding: 0.1rem 0.35rem;
		border-radius: 0.2rem;
	}

	/* File previews */
	.file-label input[type="file"] { margin-top: 0.3rem; }
	.file-preview-list {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.file-preview-item {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem;
		background: rgba(255,255,255,0.04);
		border: 1px solid rgba(255,255,255,0.08);
		border-radius: 0.5rem;
	}
	.file-preview-item img {
		width: 56px;
		height: 42px;
		object-fit: cover;
		border-radius: 0.3rem;
		flex-shrink: 0;
	}
	.file-preview-info {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.file-name {
		font-size: 0.82rem;
		color: #fff;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.file-size {
		font-size: 0.72rem;
		color: rgba(255,255,255,0.35);
	}
	.position-badge {
		font-size: 0.7rem;
		font-weight: 600;
		padding: 0.15rem 0.5rem;
		background: rgba(255,255,255,0.08);
		color: rgba(255,255,255,0.6);
		border-radius: 0.3rem;
		flex-shrink: 0;
	}
	.remove-file {
		background: transparent;
		border: none;
		color: rgba(255,255,255,0.3);
		cursor: pointer;
		padding: 0.25rem 0.4rem;
		border-radius: 0.25rem;
		font-size: 0.85rem;
		flex-shrink: 0;
	}
	.remove-file:hover { color: #ff4444; }
	.swap-btn {
		background: rgba(80,160,255,0.12);
		border: none;
		color: #50a0ff;
		cursor: pointer;
		padding: 0.25rem 0.5rem;
		border-radius: 0.3rem;
		font-size: 0.75rem;
		flex-shrink: 0;
		transition: all 0.15s;
	}
	.swap-btn:hover { background: rgba(80,160,255,0.25); }

	/* Tags / toggles */
	fieldset {
		border: 1px solid rgba(255,255,255,0.1);
		border-radius: 0.5rem;
		padding: 1rem;
	}
	legend {
		font-size: 0.9rem;
		color: rgba(255,255,255,0.7);
		padding: 0 0.3rem;
	}
	.tag-grid {
		display: flex;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.tag-check {
		flex-direction: row;
		align-items: center;
		gap: 0.3rem;
		cursor: pointer;
	}
	.toggle-label {
		flex-direction: row;
		align-items: center;
		gap: 0.5rem;
		cursor: pointer;
	}
	.error {
		color: #ff4444;
		padding: 0.75rem;
		background: rgba(255,0,0,0.1);
		border-radius: 0.5rem;
	}
	button:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
</style>
