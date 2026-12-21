import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { documentTypes, employeeDocuments, employees, users } from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { CryptoService } from '../../common/crypto.service';
import { hasPermission, type AuthUser } from '../../common/types';
import type { Actor } from './employees.service';
import { sniffType, StorageService } from './storage.service';

export interface UploadMeta {
  documentTypeId: string;
  issuedAt?: string;
  expiresAt?: string;
  remarks?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  /** Employees can see their own non-sensitive documents; HR within scope. */
  private async canRead(user: AuthUser, employeeId: string) {
    if (user.employeeId === employeeId && hasPermission(user, 'self.view')) return true;
    return hasPermission(user, 'document.read') && this.access.canAccessEmployee(user, 'document.read', employeeId);
  }

  private async canReadSensitive(user: AuthUser, employeeId: string) {
    return hasPermission(user, 'document.sensitive.read') && this.access.canAccessEmployee(user, 'document.sensitive.read', employeeId);
  }

  async list(user: AuthUser, employeeId: string, includeHistory = false) {
    if (!(await this.canRead(user, employeeId))) throw new NotFoundException('Employee not found');
    const sensitive = await this.canReadSensitive(user, employeeId);
    const rows = await this.db
      .select({
        id: employeeDocuments.id,
        documentTypeId: employeeDocuments.documentTypeId,
        documentType: documentTypes.name,
        category: documentTypes.category,
        isSensitive: documentTypes.isSensitive,
        fileName: employeeDocuments.fileName,
        mimeType: employeeDocuments.mimeType,
        sizeBytes: employeeDocuments.sizeBytes,
        issuedAt: employeeDocuments.issuedAt,
        expiresAt: employeeDocuments.expiresAt,
        remarks: employeeDocuments.remarks,
        version: employeeDocuments.version,
        supersededAt: employeeDocuments.supersededAt,
        uploadedBy: users.displayName,
        createdAt: employeeDocuments.createdAt,
      })
      .from(employeeDocuments)
      .innerJoin(documentTypes, eq(documentTypes.id, employeeDocuments.documentTypeId))
      .innerJoin(users, eq(users.id, employeeDocuments.uploadedById))
      .where(and(eq(employeeDocuments.employeeId, employeeId), includeHistory ? undefined : isNull(employeeDocuments.supersededAt)))
      .orderBy(asc(documentTypes.sortOrder), desc(employeeDocuments.version));
    return rows.filter((r) => !r.isSensitive || sensitive);
  }

  async upload(employeeId: string, file: Express.Multer.File | undefined, meta: UploadMeta, actor: Actor) {
    if (actor.user.employeeId === employeeId) throw new ForbiddenException('Upload to your own 201 file through HR');
    await this.access.assertEmployee(actor.user, 'document.upload', employeeId);
    if (!file) throw new BadRequestException('Attach a file');
    const type = sniffType(file.buffer);
    if (!type) throw new BadRequestException('Only PDF, JPG, PNG and DOCX files are accepted');
    for (const d of [meta.issuedAt, meta.expiresAt]) if (d && !DATE.test(d)) throw new BadRequestException('Dates must be YYYY-MM-DD');

    const [dt] = await this.db.select().from(documentTypes).where(eq(documentTypes.id, meta.documentTypeId));
    if (!dt || !dt.isActive) throw new BadRequestException('Unknown document type');
    if (dt.isSensitive && !(await this.canReadSensitive(actor.user, employeeId))) throw new ForbiddenException('You cannot file sensitive documents');
    if (dt.hasExpiry && !meta.expiresAt) throw new BadRequestException(`${dt.name} needs an expiry date`);

    const key = await this.storage.put(file.buffer, type.ext);
    const safeName = file.originalname.replace(/[^\w.\- ()]/g, '_').slice(0, 150) || `document${type.ext}`;
    return this.db.transaction(async (tx) => {
      const [e] = await tx.select({ companyId: employees.companyId }).from(employees).where(eq(employees.id, employeeId));
      const [prev] = await tx
        .select()
        .from(employeeDocuments)
        .where(and(eq(employeeDocuments.employeeId, employeeId), eq(employeeDocuments.documentTypeId, dt.id), isNull(employeeDocuments.supersededAt)))
        .for('update');
      if (prev) await tx.update(employeeDocuments).set({ supersededAt: new Date() }).where(eq(employeeDocuments.id, prev.id));
      const [doc] = await tx
        .insert(employeeDocuments)
        .values({
          employeeId,
          documentTypeId: dt.id,
          fileName: safeName,
          storageKey: key,
          mimeType: type.mime,
          sizeBytes: file.size,
          sha256: CryptoService.sha256(file.buffer),
          issuedAt: meta.issuedAt || null,
          expiresAt: meta.expiresAt || null,
          remarks: meta.remarks?.slice(0, 500) || null,
          version: (prev?.version ?? 0) + 1,
          uploadedById: actor.user.id,
        })
        .returning();
      await this.audit.log(
        actor,
        {
          action: prev ? 'document.replace' : 'document.upload',
          entity: 'employee_document',
          entityId: doc.id,
          companyId: e.companyId,
          before: prev ? { id: prev.id, version: prev.version, fileName: prev.fileName } : null,
          after: { employeeId, type: dt.code, fileName: safeName, version: doc.version, sha256: doc.sha256 },
        },
        tx,
      );
      return { id: doc.id, version: doc.version };
    });
  }

  async download(user: AuthUser, documentId: string, actor: Actor) {
    const [doc] = await this.db
      .select({ d: employeeDocuments, isSensitive: documentTypes.isSensitive, companyId: employees.companyId })
      .from(employeeDocuments)
      .innerJoin(documentTypes, eq(documentTypes.id, employeeDocuments.documentTypeId))
      .innerJoin(employees, eq(employees.id, employeeDocuments.employeeId))
      .where(eq(employeeDocuments.id, documentId));
    if (!doc || !(await this.canRead(user, doc.d.employeeId))) throw new NotFoundException('Document not found');
    if (doc.isSensitive && !(await this.canReadSensitive(user, doc.d.employeeId))) throw new NotFoundException('Document not found');
    await this.audit.log(actor, { action: 'document.download', entity: 'employee_document', entityId: documentId, companyId: doc.companyId });
    return { stream: this.storage.stream(doc.d.storageKey), fileName: doc.d.fileName, mimeType: doc.d.mimeType };
  }
}
