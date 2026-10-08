import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type StoredObject } from '@flydesk/inbox';
import {
  baseMime,
  CANDIDATE_FILE_MAX_BYTES,
  CANDIDATE_FILE_TYPES,
  type CandidateFileKind,
  type CandidateFileView,
  scopeFilter,
} from '@flydesk/shared';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { MediaService } from '../media/media.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds, MANAGEMENT } from '../users/founder-privacy.js';
import { RecruitmentService } from './recruitment.service.js';

/** The first bytes each allowed type must start with, so a renamed program is refused. */
const MAGIC: Readonly<Record<string, readonly number[][]>> = {
  pdf: [[0x25, 0x50, 0x44, 0x46]],
  doc: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]],
  docx: [[0x50, 0x4b, 0x03, 0x04]],
  jpg: [[0xff, 0xd8, 0xff]],
  png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
};

export interface UploadedFileLike {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

export interface CheckedFile {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
}

const BY_EXTENSION: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CANDIDATE_FILE_TYPES).map(([mime, ext]) => [ext, mime]),
);

/**
 * CVs and other documents on a candidate (ADR 0022). Same access as the candidate: HR, the
 * Founder and Owners, or a recruiter for their own candidates. Files are virus-scanned and stored
 * privately; downloads always save to disk rather than open in the page.
 */
@Injectable()
export class CandidateFilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly recruitment: RecruitmentService,
  ) {}

  private async candidate(actor: StaffActor, id: string) {
    const c = await this.prisma.db.hrCandidate.findFirst({
      where: { id, ...this.recruitment.candidateWhere(actor) },
      select: { id: true },
    });
    if (!c) throw Problem.notFound();
    return c;
  }

  async list(actor: StaffActor, candidateId: string): Promise<CandidateFileView[]> {
    await this.candidate(actor, candidateId);
    const rows = await this.prisma.db.hrCandidateFile.findMany({
      where: { candidateId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const users = await this.prisma.db.user.findMany({
      where: {
        id: { in: [...new Set(rows.flatMap((r) => (r.uploadedBy ? [r.uploadedBy] : [])))] },
      },
      select: { id: true, displayName: true },
    });
    const hidden = new Set(await hiddenUserIds(this.prisma, actor));
    const names = new Map(users.map((u) => [u.id, hidden.has(u.id) ? MANAGEMENT : u.displayName]));
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as CandidateFileKind,
      fileName: r.fileName,
      mimeType: r.mimeType,
      size: r.fileSize,
      uploadedBy: r.uploadedBy ? (names.get(r.uploadedBy) ?? '') : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async upload(
    actor: StaffActor,
    candidateId: string,
    kind: CandidateFileKind,
    file: UploadedFileLike,
  ): Promise<{ id: string }> {
    await this.candidate(actor, candidateId);
    if (!scopeFilter(actor, 'candidate.update')) throw Problem.forbidden();
    const checked = await this.check(file);
    const row = await this.put(actor.organizationId, candidateId, checked);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrCandidateFile.create({
        data: {
          ...row,
          organizationId: actor.organizationId,
          candidateId,
          kind,
          uploadedBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.candidate_file_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_candidate',
        entityId: candidateId,
        metadata: { fileId: row.id, kind, fileName: row.fileName, size: row.fileSize },
      });
    });
    return { id: row.id };
  }

  /**
   * Refuses anything that is not a PDF, Word document or photo up to 10 MB (judged by its first
   * bytes, not its name) and runs the virus scan. Also used by the public careers page.
   */
  async check(file: UploadedFileLike): Promise<CheckedFile> {
    this.media.storage();
    const bytes = new Uint8Array(file.buffer);
    if (bytes.byteLength > CANDIDATE_FILE_MAX_BYTES)
      throw Problem.validation([{ path: 'file', message: 'This file is larger than 10 MB.' }]);
    const fileName = cleanFileName(file.originalname);
    const ext = fileName.includes('.') ? (fileName.split('.').pop() ?? '').toLowerCase() : '';
    let mimeType = baseMime(file.mimetype || '');
    if (!CANDIDATE_FILE_TYPES[mimeType])
      mimeType = BY_EXTENSION[ext === 'jpeg' ? 'jpg' : ext] ?? mimeType;
    const type = CANDIDATE_FILE_TYPES[mimeType];
    if (!type || !(MAGIC[type] ?? []).some((m) => m.every((b, i) => bytes[i] === b)))
      throw Problem.validation([
        { path: 'file', message: 'Upload a PDF, Word document, or a JPG or PNG photo.' },
      ]);
    await this.media.scan(bytes);
    return { bytes, fileName, mimeType };
  }

  /** Stores a checked file privately; returns the columns for its hr_candidate_files row. */
  async put(organizationId: string, candidateId: string, f: CheckedFile) {
    const id = uuidv7();
    const storageKey = `org/${organizationId}/hr/candidates/${candidateId}/${id}`;
    await this.media.storage().put(storageKey, f.bytes, f.mimeType);
    return {
      id,
      fileName: f.fileName,
      mimeType: f.mimeType,
      fileSize: f.bytes.byteLength,
      sha256: createHash('sha256').update(f.bytes).digest('hex'),
      storageKey,
    };
  }

  async content(
    actor: StaffActor,
    id: string,
  ): Promise<{ object: StoredObject; fileName: string; mimeType: string }> {
    const row = await this.prisma.db.hrCandidateFile.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    await this.candidate(actor, row.candidateId);
    const object = await this.media.storage().get(row.storageKey);
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'hr.candidate_file_downloaded',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'hr_candidate',
      entityId: row.candidateId,
      metadata: { fileId: id },
    });
    return { object, fileName: row.fileName, mimeType: row.mimeType };
  }

  /** Hidden from the candidate's page; the stored copy stays for the audit trail. */
  async remove(actor: StaffActor, id: string): Promise<void> {
    const row = await this.prisma.db.hrCandidateFile.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    await this.candidate(actor, row.candidateId);
    if (!scopeFilter(actor, 'candidate.update')) throw Problem.forbidden();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrCandidateFile.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.candidate_file_removed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_candidate',
        entityId: row.candidateId,
        metadata: { fileId: id, fileName: row.fileName },
      });
    });
  }
}

function cleanFileName(name: string): string {
  // Multer reads the name as Latin-1; browsers send UTF-8 (Arabic names would turn to noise).
  const unicode = Array.from({ length: name.length }, (_, i) => name.charCodeAt(i)).some(
    (c) => c > 0xff,
  );
  const utf8 = unicode ? name : Buffer.from(name, 'latin1').toString('utf8');
  const decoded = utf8.includes('�') ? name : utf8;
  const base = decoded.split(/[\\/]/).pop() ?? '';
  const clean = base
    .replace(/[\p{Cc}"<>|:*?]/gu, '')
    .trim()
    .slice(-200);
  return clean || 'file';
}
