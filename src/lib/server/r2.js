import {
	S3Client,
	PutObjectCommand,
	GetObjectCommand,
	DeleteObjectCommand,
	DeleteObjectsCommand,
	ListObjectsV2Command,
	CreateMultipartUploadCommand,
	UploadPartCommand,
	ListPartsCommand,
	CompleteMultipartUploadCommand,
	AbortMultipartUploadCommand
} from '@aws-sdk/client-s3';
import { env } from '$env/dynamic/private';

const R2 = new S3Client({
	region: 'auto',
	endpoint: env.R2_ENDPOINT,
	credentials: {
		accessKeyId: env.R2_ACCESS_KEY_ID,
		secretAccessKey: env.R2_SECRET_ACCESS_KEY
	}
});

/**
 * Upload a file buffer to R2 and return its public URL.
 * @param {Buffer|Uint8Array} body
 * @param {string} key  – object key (e.g. "artworks/my-image.webp")
 * @param {string} contentType
 * @returns {Promise<string>} public URL
 */
export async function uploadToR2(body, key, contentType) {
	await R2.send(
		new PutObjectCommand({
			Bucket: env.R2_BUCKET,
			Key: key,
			Body: body,
			ContentType: contentType,
			CacheControl: 'public, max-age=31536000, immutable'
		})
	);
	return `${env.R2_PUBLIC_URL}/${key}`;
}

/**
 * Delete an object from R2.
 * @param {string} key
 */
export async function deleteFromR2(key) {
	await R2.send(
		new DeleteObjectCommand({
			Bucket: env.R2_BUCKET,
			Key: key
		})
	);
}

/** Public URL of an object key. */
export const publicUrl = (key) => `${env.R2_PUBLIC_URL}/${key}`;

/** Read an object. Throws (name 'NoSuchKey') when it doesn't exist. */
export function getFromR2(key) {
	return R2.send(new GetObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
}

/**
 * Delete everything under a prefix. The prefix must name a folder at least two
 * levels deep ("videos/<id>/"), so a bad value can't empty the bucket.
 * @param {string} prefix
 */
export async function deletePrefixFromR2(prefix) {
	if (!/^[\w-]+\/[\w-]+\/$/.test(prefix)) throw new Error(`Refusing to delete prefix "${prefix}"`);
	for (;;) {
		const { Contents, IsTruncated } = await R2.send(
			new ListObjectsV2Command({ Bucket: env.R2_BUCKET, Prefix: prefix })
		);
		if (!Contents?.length) return;
		const { Errors } = await R2.send(
			new DeleteObjectsCommand({
				Bucket: env.R2_BUCKET,
				Delete: { Objects: Contents.map((o) => ({ Key: o.Key })), Quiet: true }
			})
		);
		if (Errors?.length) throw new Error(`Could not delete ${Errors.length} files under ${prefix}`);
		if (!IsTruncated) return;
	}
}

// ── Multipart uploads (files too big for one request) ──────────────────────

/** @returns {Promise<string>} upload id */
export async function startMultipart(key, contentType) {
	const { UploadId } = await R2.send(
		new CreateMultipartUploadCommand({
			Bucket: env.R2_BUCKET,
			Key: key,
			ContentType: contentType,
			CacheControl: 'public, max-age=31536000, immutable'
		})
	);
	return UploadId;
}

export async function uploadPart(key, uploadId, partNumber, body) {
	await R2.send(
		new UploadPartCommand({ Bucket: env.R2_BUCKET, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: body })
	);
}

/** Joins the uploaded parts. Throws if their sizes don't add up to `size`. */
export async function finishMultipart(key, uploadId, size) {
	const parts = [];
	let marker;
	do {
		const page = await R2.send(
			new ListPartsCommand({ Bucket: env.R2_BUCKET, Key: key, UploadId: uploadId, PartNumberMarker: marker })
		);
		parts.push(...(page.Parts ?? []));
		marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
	} while (marker);
	const received = parts.reduce((sum, p) => sum + p.Size, 0);
	if (received !== size) throw new Error(`Upload incomplete: got ${received} of ${size} bytes.`);
	await R2.send(
		new CompleteMultipartUploadCommand({
			Bucket: env.R2_BUCKET,
			Key: key,
			UploadId: uploadId,
			MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag })) }
		})
	);
}

export async function abortMultipart(key, uploadId) {
	await R2.send(new AbortMultipartUploadCommand({ Bucket: env.R2_BUCKET, Key: key, UploadId: uploadId }));
}
