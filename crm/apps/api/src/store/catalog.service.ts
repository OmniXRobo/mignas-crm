import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma, Product, ProductFile } from '@flydesk/db';
import type {
  ProductFileKind,
  ProductFileView,
  ProductInput,
  ProductView,
  StaffProductView,
} from '@flydesk/shared';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { MediaService } from '../media/media.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface UploadedStoreFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

export const MAX_STORE_FILE_BYTES = 50 * 1024 * 1024;

/** Which files each kind accepts, by extension (browsers report .set and .ex5 inconsistently). */
const KIND_RULES: Record<
  ProductFileKind,
  { ext: RegExp; mime: (name: string) => string; label: string }
> = {
  performance: { ext: /\.pdf$/i, mime: () => 'application/pdf', label: 'a PDF' },
  guide: { ext: /\.pdf$/i, mime: () => 'application/pdf', label: 'a PDF' },
  preset: { ext: /\.set$/i, mime: () => 'application/octet-stream', label: 'a .set preset' },
  ea: {
    ext: /\.(ex5|zip)$/i,
    mime: () => 'application/octet-stream',
    label: 'an .ex5 or .zip file',
  },
  image: {
    ext: /\.(png|jpe?g|webp)$/i,
    mime: (n) =>
      /\.png$/i.test(n) ? 'image/png' : /\.webp$/i.test(n) ? 'image/webp' : 'image/jpeg',
    label: 'a PNG, JPEG or WebP picture',
  },
};

/** Files every signed-in client may open; presets and the EA itself need a licence. */
export const OPEN_KINDS: ReadonlySet<string> = new Set(['performance', 'guide', 'image']);

type ProductWithFiles = Product & { files: ProductFile[] };

export const fileView = (f: ProductFile): ProductFileView => ({
  id: f.id,
  kind: f.kind as ProductFileKind,
  fileName: f.fileName,
  fileSize: f.fileSize,
  createdAt: f.createdAt.toISOString(),
});

function baseView(p: ProductWithFiles, files: ProductFile[]): Omit<ProductView, 'owned'> {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    model: p.model,
    tagline: p.tagline,
    description: p.description,
    markets: p.markets,
    prices: { monthly: p.priceMonthly, yearly: p.priceYearly, lifetime: p.priceLifetime },
    currency: p.currency,
    ibFree: p.ibFree,
    hasInstallGuide: Boolean(p.installGuide),
    files: files.map(fileView),
  };
}

/** The EA catalogue: products, their files, and what clients may download. */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
  ) {}

  // ───────────── Staff ─────────────

  async list(actor: StaffActor): Promise<StaffProductView[]> {
    const rows = await this.prisma.db.product.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      include: { files: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    const counts = await this.prisma.db.licence.groupBy({
      by: ['productId'],
      where: { organizationId: actor.organizationId, status: 'active' },
      _count: { _all: true },
    });
    const active = new Map(counts.map((c) => [c.productId, c._count._all]));
    return rows.map((p) => ({
      ...baseView(p, p.files),
      status: p.status,
      sortOrder: p.sortOrder,
      installGuide: p.installGuide,
      version: p.version,
      updatedAt: p.updatedAt.toISOString(),
      activeLicences: active.get(p.id) ?? 0,
    }));
  }

  async create(actor: StaffActor, input: ProductInput): Promise<{ id: string }> {
    return this.prisma.db.$transaction(async (tx) => {
      await this.assertSlugFree(tx, actor.organizationId, input.slug);
      const p = await tx.product.create({
        data: {
          organizationId: actor.organizationId,
          ...input,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.product_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'product',
        entityId: p.id,
        diff: { ...input },
      });
      return { id: p.id };
    });
  }

  /** `version` is the one the editor loaded; a stale save is refused rather than overwriting. */
  async update(
    actor: StaffActor,
    id: string,
    version: number,
    input: ProductInput,
  ): Promise<{ version: number }> {
    return this.prisma.db.$transaction(async (tx) => {
      const p = await tx.product.findFirst({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
      });
      if (!p) throw Problem.notFound();
      if (input.slug !== p.slug) await this.assertSlugFree(tx, actor.organizationId, input.slug);
      const r = await tx.product.updateMany({
        where: { id, version },
        data: { ...input, version: { increment: 1 }, updatedBy: actor.userId },
      });
      if (r.count === 0)
        throw Problem.conflict('Someone else saved this EA. Reload and try again.');
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        const old = (p as Record<string, unknown>)[k];
        if (old !== v) {
          before[k] = old ?? null;
          after[k] = v;
        }
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.product_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'product',
        entityId: id,
        diff: { before, after } as Prisma.InputJsonValue,
      });
      return { version: version + 1 };
    });
  }

  private async assertSlugFree(
    tx: Prisma.TransactionClient,
    organizationId: string,
    slug: string,
  ): Promise<void> {
    const taken = await tx.product.findUnique({
      where: { organizationId_slug: { organizationId, slug } },
    });
    if (taken)
      throw Problem.validation([
        { path: 'slug', message: 'Another EA already uses this short name.' },
      ]);
  }

  async addFile(
    actor: StaffActor,
    productId: string,
    kind: ProductFileKind,
    file: UploadedStoreFile,
  ): Promise<ProductFileView> {
    const rule = KIND_RULES[kind];
    const name = file.originalname
      .normalize('NFC')
      .replace(/[\\/\0]/g, '_')
      .slice(0, 200);
    if (!rule.ext.test(name))
      throw Problem.validation([{ path: 'file', message: `Choose ${rule.label}.` }]);
    const product = await this.prisma.db.product.findFirst({
      where: { id: productId, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!product) throw Problem.notFound();
    const store = this.media.storage();
    const bytes = new Uint8Array(file.buffer);
    await this.media.scan(bytes);
    const key = `store/products/${productId}/${uuidv7()}`;
    const mimeType = rule.mime(name);
    await store.put(key, bytes, mimeType);
    return this.prisma.db.$transaction(async (tx) => {
      const row = await tx.productFile.create({
        data: {
          organizationId: actor.organizationId,
          productId,
          kind,
          fileName: name,
          mimeType,
          fileSize: bytes.byteLength,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          storageKey: key,
          uploadedBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.product_file_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'product',
        entityId: productId,
        diff: { fileId: row.id, kind, fileName: name, sha256: row.sha256 },
      });
      return fileView(row);
    });
  }

  async removeFile(actor: StaffActor, fileId: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const f = await tx.productFile.findFirst({
        where: { id: fileId, organizationId: actor.organizationId, deletedAt: null },
      });
      if (!f) throw Problem.notFound();
      await tx.productFile.update({ where: { id: f.id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.product_file_removed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'product',
        entityId: f.productId,
        diff: { fileId: f.id, kind: f.kind, fileName: f.fileName },
      });
    });
  }

  /** Staff open any file of an EA in their organization. */
  async staffFile(actor: StaffActor, fileId: string) {
    const f = await this.prisma.db.productFile.findFirst({
      where: { id: fileId, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!f) throw Problem.notFound();
    return { ...f, object: await this.media.storage().get(f.storageKey) };
  }

  // ───────────── Clients ─────────────

  /** EAs on sale. Licence holders also see the presets and the EA file. */
  async storefront(organizationId: string, portalAccountId: string): Promise<ProductView[]> {
    const [rows, owned] = await Promise.all([
      this.prisma.db.product.findMany({
        where: { organizationId, status: 'active', deletedAt: null },
        include: { files: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } } },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.ownedProductIds(portalAccountId),
    ]);
    return rows.map((p) => {
      const has = owned.has(p.id);
      return {
        ...baseView(
          p,
          p.files.filter((f) => has || OPEN_KINDS.has(f.kind)),
        ),
        owned: has,
      };
    });
  }

  async ownedProductIds(portalAccountId: string): Promise<Set<string>> {
    const now = new Date();
    const rows = await this.prisma.db.licence.findMany({
      where: {
        portalAccountId,
        status: 'active',
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { productId: true },
    });
    return new Set(rows.map((r) => r.productId));
  }

  async clientFile(organizationId: string, portalAccountId: string, fileId: string) {
    const f = await this.prisma.db.productFile.findFirst({
      where: {
        id: fileId,
        organizationId,
        deletedAt: null,
        product: { deletedAt: null, status: { not: 'draft' } },
      },
    });
    if (!f) throw Problem.notFound();
    if (!OPEN_KINDS.has(f.kind) && !(await this.ownedProductIds(portalAccountId)).has(f.productId))
      throw Problem.forbidden('This file comes with an active licence for this EA.');
    return { ...f, object: await this.media.storage().get(f.storageKey) };
  }

  /** "How to install" as text; the licence key is filled in when the client has one. */
  async installGuide(
    organizationId: string,
    portalAccountId: string | null,
    productId: string,
    licenceKey: string | null,
  ): Promise<{ fileName: string; text: string }> {
    const p = await this.prisma.db.product.findFirst({
      where: { id: productId, organizationId, deletedAt: null },
    });
    if (!p?.installGuide || (portalAccountId && p.status === 'draft')) throw Problem.notFound();
    const header = [
      `${p.name} (${p.model})`,
      '='.repeat(Math.min(60, p.name.length + p.model.length + 3)),
      ...(licenceKey ? ['', `Your licence key: ${licenceKey}`] : []),
      '',
    ];
    return {
      fileName: `How to install ${p.name}.txt`,
      text: `${header.join('\n')}\n${p.installGuide.trim()}\n`,
    };
  }
}
