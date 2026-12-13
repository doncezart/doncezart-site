import adapter from '@sveltejs/adapter-node';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter: adapter(),
		csp: {
			mode: 'auto',
			directives: {
				'default-src': ["'self'"],
				'script-src': [
					"'self'",
					"'unsafe-inline'",
					'https://challenges.cloudflare.com',
					'https://analytics.ceza.ro'
				],
				'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
				'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
				'img-src': [
					"'self'",
					'data:',
					'blob:',
					'https://doncezart.nyc3.cdn.digitaloceanspaces.com',
					'https://cdn.doncez.art',
					'https://i.ytimg.com',
					'https://yt3.googleusercontent.com',
					'https://yt3.ggpht.com',
					'https://avatars.githubusercontent.com',
					'https://*.tiktokcdn.com',
					'https://*.tiktokcdn-us.com',
					'https://static-cdn.jtvnw.net',
					'https://*.cdninstagram.com',
					'https://*.fbcdn.net',
					'https://pbs.twimg.com'
				],
				'media-src': ["'self'", 'blob:', 'https://cdn.doncez.art'],
				'worker-src': ["'self'", 'blob:'],
				'connect-src': [
					"'self'",
					'https://cdn.doncez.art',
					'https://challenges.cloudflare.com',
					'https://analytics.ceza.ro',
					'https://i.ytimg.com',
					'https://yt3.googleusercontent.com',
					'https://yt3.ggpht.com',
					'https://avatars.githubusercontent.com',
					'https://*.tiktokcdn.com',
					'https://*.tiktokcdn-us.com',
					'https://static-cdn.jtvnw.net',
					'https://*.cdninstagram.com',
					'https://*.fbcdn.net',
					'https://pbs.twimg.com'
				],
				'frame-src': ['https://challenges.cloudflare.com', 'https://www.youtube-nocookie.com'],
				'object-src': ["'none'"],
				'base-uri': ["'self'"],
				'form-action': ["'self'"],
				'frame-ancestors': ["'self'"]
			}
		}
	}
};

export default config;
