import { useEffect, useState } from 'react';
import { Check, Copy, Database, Download, FileJson } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

export function SchemaSpecsView() {
  const [mode, setMode] = useState<'postgres' | 'openapi'>('postgres');
  const [sqlText, setSqlText] = useState('');
  const [openApiText, setOpenApiText] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void (async () => {
      const [sqlRes, specRes] = await Promise.all([
        apiRequest<string>('/schema/postgres'),
        apiRequest<Record<string, unknown>>('/openapi.json'),
      ]);
      if (sqlRes.ok) {
        setSqlText(typeof sqlRes.data === 'string' ? sqlRes.data : sqlRes.rawText);
      }
      if (specRes.ok) {
        setOpenApiText(JSON.stringify(specRes.data, null, 2));
      }
    })();
  }, []);

  const activeText = mode === 'postgres' ? sqlText : openApiText;
  const filename = mode === 'postgres' ? 'smartattend-schema.sql' : 'smartattend-openapi.json';

  async function handleCopy() {
    await navigator.clipboard.writeText(activeText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function handleDownload() {
    const blob = new Blob([activeText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex bg-slate-200/70 p-1 rounded-md">
          <button
            type="button"
            onClick={() => setMode('postgres')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
              mode === 'postgres' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5" /> PostgreSQL schema.sql
          </button>
          <button
            type="button"
            onClick={() => setMode('openapi')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
              mode === 'openapi' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileJson className="w-3.5 h-3.5" /> OpenAPI 3.1 Spec
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F2942] hover:bg-[#163A5C] rounded-md"
          >
            <Download className="w-3.5 h-3.5" /> Download {filename}
          </button>
        </div>
      </div>

      <div className="bg-slate-950 text-slate-100 rounded-lg border border-slate-800 overflow-auto max-h-[680px] p-5">
        <pre className="text-xs font-mono leading-relaxed whitespace-pre">
          {activeText || 'Loading specification...'}
        </pre>
      </div>
    </div>
  );
}
