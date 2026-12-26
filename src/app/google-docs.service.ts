import { Injectable, inject } from '@angular/core';
import { AuthenticationService } from './authentication.service';
import {
  GOOGLE_DOC_MIME_TYPE,
  GoogleDocListItem,
  GoogleDocResource,
  buildAppendTextRequests,
  buildReplaceAllTextRequests,
  formatDocsApiError,
  sanitizeDocTitle,
} from './google-docs.types';

const DOCS_API_BASE = 'https://docs.googleapis.com/v1/documents';
const DRIVE_FILES_BASE = 'https://www.googleapis.com/drive/v3/files';

export class DocsUnauthorizedError extends Error {
  constructor(message = 'Your Google Docs session has expired. Please sign in again.') {
    super(message);
    this.name = 'DocsUnauthorizedError';
  }
}

@Injectable({
  providedIn: 'root',
})
export class GoogleDocsService {
  private readonly auth = inject(AuthenticationService);

  private requireToken(): string {
    const token = this.auth.getAccessToken();
    if (!token) {
      throw new DocsUnauthorizedError(
        'Connect your Google account to access Google Docs.',
      );
    }
    return token;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const token = this.requireToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);

    const response = await fetch(url, { ...init, headers });
    if (!response.ok) {
      let bodyMsg = '';
      try {
        const json = (await response.json()) as { error?: { message?: string } };
        bodyMsg = json?.error?.message ?? '';
      } catch {
        // Ignore non-JSON body
      }
      if (response.status === 401) {
        this.auth.clearAccessToken();
        throw new DocsUnauthorizedError(formatDocsApiError(401, bodyMsg));
      }
      throw new Error(formatDocsApiError(response.status, bodyMsg));
    }
    return response;
  }

  async listDocs(search = '', pageSize = 40): Promise<GoogleDocListItem[]> {
    const parts = [`mimeType = '${GOOGLE_DOC_MIME_TYPE}'`, 'trashed = false'];
    const trimmed = search.trim();
    if (trimmed) {
      const escaped = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      parts.push(`name contains '${escaped}'`);
    }
    const params = new URLSearchParams({
      q: parts.join(' and '),
      pageSize: String(pageSize),
      orderBy: 'modifiedTime desc',
      fields: 'files(id,name,modifiedTime,createdTime,webViewLink,owners(displayName,emailAddress))',
    });
    const res = await this.request(`${DRIVE_FILES_BASE}?${params.toString()}`);
    const data = (await res.json()) as { files?: GoogleDocListItem[] };
    return Array.isArray(data.files) ? data.files : [];
  }

  async getDocument(documentId: string): Promise<GoogleDocResource> {
    const res = await this.request(`${DOCS_API_BASE}/${encodeURIComponent(documentId)}`);
    return (await res.json()) as GoogleDocResource;
  }

  async createDocument(title: string, initialText = ''): Promise<GoogleDocResource> {
    const safeTitle = sanitizeDocTitle(title);
    const res = await this.request(DOCS_API_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: safeTitle }),
    });
    const created = (await res.json()) as GoogleDocResource;
    if (initialText.trim()) {
      return this.replaceDocumentText(created, initialText);
    }
    return created;
  }

  async replaceDocumentText(
    doc: GoogleDocResource,
    nextText: string,
  ): Promise<GoogleDocResource> {
    const requests = buildReplaceAllTextRequests(doc, nextText);
    if (requests.length > 0) {
      await this.request(`${DOCS_API_BASE}/${encodeURIComponent(doc.documentId)}:batchUpdate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests }),
      });
    }
    return this.getDocument(doc.documentId);
  }

  async appendDocumentText(
    doc: GoogleDocResource,
    textToAppend: string,
  ): Promise<GoogleDocResource> {
    const requests = buildAppendTextRequests(doc, textToAppend);
    if (requests.length > 0) {
      await this.request(`${DOCS_API_BASE}/${encodeURIComponent(doc.documentId)}:batchUpdate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests }),
      });
    }
    return this.getDocument(doc.documentId);
  }

  async renameDocument(documentId: string, nextTitle: string): Promise<void> {
    const safeTitle = sanitizeDocTitle(nextTitle);
    await this.request(`${DRIVE_FILES_BASE}/${encodeURIComponent(documentId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: safeTitle }),
    });
  }

  async trashDocument(documentId: string): Promise<void> {
    await this.request(`${DRIVE_FILES_BASE}/${encodeURIComponent(documentId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }

  async deleteDocumentPermanently(documentId: string): Promise<void> {
    await this.request(`${DRIVE_FILES_BASE}/${encodeURIComponent(documentId)}`, {
      method: 'DELETE',
    });
  }
}
