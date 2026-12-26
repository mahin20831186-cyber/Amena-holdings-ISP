export const GOOGLE_DOCS_SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/documents.readonly',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
] as const;

export const GOOGLE_DOC_MIME_TYPE = 'application/vnd.google-apps.document';

export interface GoogleDocListItem {
  id: string;
  name: string;
  modifiedTime?: string;
  createdTime?: string;
  owners?: { displayName?: string; emailAddress?: string }[];
  webViewLink?: string;
}

export interface GoogleDocTextRun {
  content?: string;
}

export interface GoogleDocParagraphElement {
  startIndex?: number;
  endIndex?: number;
  textRun?: GoogleDocTextRun;
}

export interface GoogleDocParagraph {
  elements?: GoogleDocParagraphElement[];
}

export interface GoogleDocTableCell {
  content?: GoogleDocStructuralElement[];
}

export interface GoogleDocTableRow {
  tableCells?: GoogleDocTableCell[];
}

export interface GoogleDocTable {
  tableRows?: GoogleDocTableRow[];
}

export interface GoogleDocStructuralElement {
  startIndex?: number;
  endIndex?: number;
  paragraph?: GoogleDocParagraph;
  table?: GoogleDocTable;
}

export interface GoogleDocResource {
  documentId: string;
  title: string;
  revisionId?: string;
  body?: {
    content?: GoogleDocStructuralElement[];
  };
}

export interface DocsBatchUpdateRequest {
  deleteContentRange?: {
    range: {
      startIndex: number;
      endIndex: number;
    };
  };
  insertText?: {
    location: {
      index: number;
    };
    text: string;
  };
}

export function extractDocumentPlainText(doc: GoogleDocResource | null | undefined): string {
  const elements = doc?.body?.content;
  if (!Array.isArray(elements) || elements.length === 0) {
    return '';
  }

  const parts: string[] = [];

  const readElements = (list: GoogleDocStructuralElement[]) => {
    for (const el of list) {
      if (el.paragraph?.elements) {
        for (const pe of el.paragraph.elements) {
          if (typeof pe.textRun?.content === 'string') {
            parts.push(pe.textRun.content);
          }
        }
      } else if (el.table?.tableRows) {
        for (const row of el.table.tableRows) {
          const cells = row.tableCells ?? [];
          for (let i = 0; i < cells.length; i += 1) {
            if (Array.isArray(cells[i].content)) {
              readElements(cells[i].content!);
            }
            if (i < cells.length - 1) {
              parts.push(' | ');
            }
          }
        }
      }
    }
  };

  readElements(elements);

  // Google Docs always includes a trailing structural newline at the end of the body
  const joined = parts.join('');
  return joined.endsWith('\n') ? joined.slice(0, -1) : joined;
}

export function getDocumentBodyEndIndex(doc: GoogleDocResource | null | undefined): number {
  const content = doc?.body?.content;
  if (!Array.isArray(content) || content.length === 0) {
    return 1;
  }
  const last = content[content.length - 1];
  const endIndex = typeof last?.endIndex === 'number' ? last.endIndex : 1;
  return Math.max(1, endIndex);
}

export function buildReplaceAllTextRequests(
  doc: GoogleDocResource | null | undefined,
  nextText: string,
): DocsBatchUpdateRequest[] {
  const requests: DocsBatchUpdateRequest[] = [];
  const bodyEnd = getDocumentBodyEndIndex(doc);

  // Preserve the final mandatory newline at bodyEnd - 1
  if (bodyEnd > 2) {
    requests.push({
      deleteContentRange: {
        range: {
          startIndex: 1,
          endIndex: bodyEnd - 1,
        },
      },
    });
  }

  const normalized = nextText.replace(/\r\n/g, '\n');
  if (normalized.length > 0) {
    requests.push({
      insertText: {
        location: { index: 1 },
        text: normalized,
      },
    });
  }

  return requests;
}

export function buildAppendTextRequests(
  doc: GoogleDocResource | null | undefined,
  textToAppend: string,
): DocsBatchUpdateRequest[] {
  const normalized = textToAppend.replace(/\r\n/g, '\n');
  if (!normalized) return [];
  const bodyEnd = getDocumentBodyEndIndex(doc);
  const insertAt = Math.max(1, bodyEnd - 1);
  return [
    {
      insertText: {
        location: { index: insertAt },
        text: normalized,
      },
    },
  ];
}

export function countDocumentStats(text: string): {
  words: number;
  characters: number;
  lines: number;
} {
  const trimmed = text.trim();
  if (!trimmed) {
    return { words: 0, characters: text.length, lines: text ? text.split('\n').length : 0 };
  }
  return {
    words: trimmed.split(/\s+/).length,
    characters: text.length,
    lines: text.split('\n').length,
  };
}

export function sanitizeDocTitle(raw: string, fallback = 'Untitled Document'): string {
  const cleaned = raw.trim().replace(/[\r\n\t]+/g, ' ').slice(0, 180);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function formatDocsApiError(status: number, bodyMessage?: string): string {
  if (status === 401) {
    return 'Your Google Docs session has expired. Please sign in with Google again.';
  }
  if (status === 403) {
    return (
      bodyMessage?.trim() ||
      'Access to this Google Doc was denied. Verify your account permissions and try again.'
    );
  }
  if (status === 404) {
    return 'The requested Google Doc could not be found.';
  }
  if (status === 429) {
    return 'Google Docs rate limit reached. Please wait a moment and retry.';
  }
  return bodyMessage?.trim() || `Google Docs request failed (HTTP ${status}).`;
}
