import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export interface ObjectStoreConfig {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
}

export interface StoredObject {
  body: Readable;
  contentType: string | undefined;
  contentLength: number | undefined;
  contentRange: string | undefined;
}

/**
 * Private object storage (MinIO, S3-compatible). Files are never public: the API streams them to
 * signed-in staff after checking access.
 */
export class ObjectStore {
  private readonly s3: S3Client;

  constructor(private readonly cfg: ObjectStoreConfig) {
    this.s3 = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
    });
  }

  /** Creates the bucket if it is missing (development and tests; production uses minio-init). */
  async ensureBucket(): Promise<void> {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.cfg.bucket }));
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: this.cfg.bucket }));
    }
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.byteLength,
      }),
    );
  }

  /** `range` is an HTTP Range header value such as "bytes=0-1023". */
  async get(key: string, range?: string): Promise<StoredObject> {
    const res = await this.s3.send(
      new GetObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        ...(range ? { Range: range } : {}),
      }),
    );
    return {
      body: res.Body as Readable,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
      contentRange: res.ContentRange,
    };
  }

  async bytes(key: string): Promise<Uint8Array> {
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
    if (!res.Body) throw new Error('Empty object');
    return res.Body.transformToByteArray();
  }

  async delete(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
  }

  destroy(): void {
    this.s3.destroy();
  }
}

/** Where a chat file lives in the media bucket. */
export function mediaKey(organizationId: string, attachmentId: string, at = new Date()): string {
  const y = String(at.getUTCFullYear());
  const m = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `org/${organizationId}/chat/${y}/${m}/${attachmentId}`;
}
