import { serializeCsv } from '@shared/export-utils';

function triggerBlobDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export function downloadCsv(
  filename: string,
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): void {
  const csv = serializeCsv(headers, rows);
  triggerBlobDownload(filename, csv, 'text/csv;charset=utf-8');
}

export function downloadIcs(filename: string, icsContent: string): void {
  triggerBlobDownload(filename, icsContent, 'text/calendar;charset=utf-8');
}
