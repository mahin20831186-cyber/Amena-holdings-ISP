import { Injectable, inject } from '@angular/core';
import { AuthenticationService } from './authentication.service';
import {
  GmailFolder,
  GmailLabelResource,
  GmailMessageResource,
  GmailMessageSummary,
  GmailProfileResource,
  buildRawRfc2822Message,
  formatGmailApiError,
  summarizeGmailMessage,
} from './gmail.types';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailUnauthorizedError extends Error {
  constructor(message = 'Your Gmail session has expired. Please sign in again.') {
    super(message);
    this.name = 'GmailUnauthorizedError';
  }
}

export interface GmailListResult {
  messages: GmailMessageSummary[];
  nextPageToken?: string;
}

@Injectable({
  providedIn: 'root',
})
export class GmailService {
  private readonly auth = inject(AuthenticationService);

  private requireToken(): string {
    const token = this.auth.getAccessToken();
    if (!token) {
      throw new GmailUnauthorizedError(
        'Connect your Google account to access Gmail.',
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
        throw new GmailUnauthorizedError(formatGmailApiError(401, bodyMsg));
      }
      throw new Error(formatGmailApiError(response.status, bodyMsg));
    }
    return response;
  }

  async getProfile(): Promise<GmailProfileResource> {
    const res = await this.request(`${GMAIL_API_BASE}/profile`);
    return (await res.json()) as GmailProfileResource;
  }

  async listLabels(): Promise<GmailLabelResource[]> {
    const res = await this.request(`${GMAIL_API_BASE}/labels`);
    const data = (await res.json()) as { labels?: GmailLabelResource[] };
    return Array.isArray(data.labels) ? data.labels : [];
  }

  async listMessages(options: {
    folder: GmailFolder;
    query?: string;
    maxResults?: number;
    pageToken?: string;
  }): Promise<GmailListResult> {
    const params = new URLSearchParams({
      maxResults: String(options.maxResults ?? 20),
    });

    if (options.folder !== 'ALL') {
      params.append('labelIds', options.folder);
    }
    if (options.query?.trim()) {
      params.set('q', options.query.trim());
    }
    if (options.pageToken) {
      params.set('pageToken', options.pageToken);
    }

    const listRes = await this.request(`${GMAIL_API_BASE}/messages?${params.toString()}`);
    const listData = (await listRes.json()) as {
      messages?: { id: string; threadId?: string }[];
      nextPageToken?: string;
    };

    const stubList = Array.isArray(listData.messages) ? listData.messages : [];
    if (stubList.length === 0) {
      return { messages: [], nextPageToken: listData.nextPageToken };
    }

    // Fetch metadata headers in parallel batches of 8 to keep latency low without flooding
    const summaries: GmailMessageSummary[] = [];
    for (let i = 0; i < stubList.length; i += 8) {
      const batch = stubList.slice(i, i + 8);
      const batchResults = await Promise.all(
        batch.map(async (stub) => {
          const metaParams = new URLSearchParams({ format: 'metadata' });
          metaParams.append('metadataHeaders', 'From');
          metaParams.append('metadataHeaders', 'To');
          metaParams.append('metadataHeaders', 'Subject');
          metaParams.append('metadataHeaders', 'Date');
          const res = await this.request(
            `${GMAIL_API_BASE}/messages/${encodeURIComponent(stub.id)}?${metaParams.toString()}`,
          );
          const msg = (await res.json()) as GmailMessageResource;
          return summarizeGmailMessage(msg);
        }),
      );
      summaries.push(...batchResults);
    }

    return { messages: summaries, nextPageToken: listData.nextPageToken };
  }

  async getMessage(messageId: string): Promise<GmailMessageResource> {
    const res = await this.request(
      `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?format=full`,
    );
    return (await res.json()) as GmailMessageResource;
  }

  async sendEmail(params: {
    to: string;
    subject: string;
    body: string;
    cc?: string;
  }): Promise<{ id: string; threadId?: string }> {
    const raw = buildRawRfc2822Message(params);
    const res = await this.request(`${GMAIL_API_BASE}/messages/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
    });
    return (await res.json()) as { id: string; threadId?: string };
  }

  async createDraft(params: {
    to: string;
    subject: string;
    body: string;
    cc?: string;
  }): Promise<{ id: string }> {
    const raw = buildRawRfc2822Message(params);
    const res = await this.request(`${GMAIL_API_BASE}/drafts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { raw } }),
    });
    return (await res.json()) as { id: string };
  }

  async modifyLabels(
    messageId: string,
    addLabelIds: string[] = [],
    removeLabelIds: string[] = [],
  ): Promise<void> {
    await this.request(`${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/modify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    });
  }

  async trashMessage(messageId: string): Promise<void> {
    await this.request(`${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/trash`, {
      method: 'POST',
    });
  }

  async untrashMessage(messageId: string): Promise<void> {
    await this.request(`${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/untrash`, {
      method: 'POST',
    });
  }

  async deleteMessagePermanently(messageId: string): Promise<void> {
    await this.request(`${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}`, {
      method: 'DELETE',
    });
  }
}
