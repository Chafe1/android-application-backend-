import { useMemo, useState } from 'react';
import { Check, Copy, Play, Search } from 'lucide-react';
import { apiRequest, type ApiCallResult } from '../lib/api.ts';
import { API_ENDPOINTS, type EndpointSpec } from '../lib/endpoints.ts';

interface ApiExplorerProps {
  accessToken: string | null;
}

const METHOD_STYLES: Record<EndpointSpec['method'], string> = {
  GET: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  POST: 'bg-blue-50 text-blue-700 border-blue-200',
  PATCH: 'bg-amber-50 text-amber-700 border-amber-200',
  DELETE: 'bg-rose-50 text-rose-700 border-rose-200',
};

export function ApiExplorer({ accessToken }: ApiExplorerProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<EndpointSpec>(API_ENDPOINTS[0]);
  const [customPath, setCustomPath] = useState(API_ENDPOINTS[0].path);
  const [bodyText, setBodyText] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ApiCallResult | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const grouped = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = API_ENDPOINTS.filter(
      (ep) =>
        !q ||
        ep.path.toLowerCase().includes(q) ||
        ep.summary.toLowerCase().includes(q) ||
        ep.group.toLowerCase().includes(q) ||
        ep.method.toLowerCase().includes(q)
    );
    const map = new Map<string, EndpointSpec[]>();
    for (const ep of filtered) {
      const list = map.get(ep.group) || [];
      list.push(ep);
      map.set(ep.group, list);
    }
    return Array.from(map.entries());
  }, [search]);

  function handleSelect(ep: EndpointSpec) {
    setSelected(ep);
    setCustomPath(ep.path);
    setBodyText(ep.sampleBody ? JSON.stringify(ep.sampleBody, null, 2) : '');
    setResult(null);
    setIdempotencyKey('');
  }

  async function handleSend() {
    setLoading(true);
    try {
      let parsedBody: unknown = undefined;
      if (selected.method !== 'GET' && selected.method !== 'DELETE' && bodyText.trim()) {
        parsedBody = JSON.parse(bodyText);
      }
      const headers: Record<string, string> = {};
      if (idempotencyKey.trim()) {
        headers['Idempotency-Key'] = idempotencyKey.trim();
      }
      const res = await apiRequest(customPath, {
        method: selected.method,
        token: selected.auth === 'Public' ? null : accessToken,
        body: parsedBody,
        headers,
      });
      setResult(res);
    } catch (err) {
      setResult({
        ok: false,
        status: 0,
        durationMs: 0,
        data: { error: { code: 'CLIENT_JSON_ERROR', message: err instanceof Error ? err.message : 'Invalid JSON body.' } },
        rawText: '',
      });
    } finally {
      setLoading(false);
    }
  }

  function buildCurl(): string {
    const url = `${window.location.origin}${customPath}`;
    const lines = [`curl -X ${selected.method} "${url}"`];
    if (selected.auth !== 'Public') {
      lines.push(`  -H "Authorization: Bearer <ACCESS_TOKEN>"`);
    }
    if (idempotencyKey.trim()) {
      lines.push(`  -H "Idempotency-Key: ${idempotencyKey.trim()}"`);
    }
    if (selected.method !== 'GET' && selected.method !== 'DELETE' && bodyText.trim()) {
      lines.push(`  -H "Content-Type: application/json"`);
      lines.push(`  -d '${bodyText.replace(/\n/g, ' ').replace(/'/g, "'\\''")}'`);
    }
    return lines.join(' \\\n');
  }

  async function copyCurl() {
    await navigator.clipboard.writeText(buildCurl());
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1800);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Endpoint list */}
      <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col max-h-[760px]">
        <div className="p-3 border-b border-slate-200 bg-slate-50">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter endpoints..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
        </div>
        <div className="overflow-y-auto divide-y divide-slate-100">
          {grouped.map(([groupName, endpoints]) => (
            <div key={groupName}>
              <div className="px-3 py-1.5 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {groupName}
              </div>
              <div className="divide-y divide-slate-100">
                {endpoints.map((ep) => {
                  const isActive = ep.id === selected.id;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => handleSelect(ep)}
                      className={`w-full text-left px-3 py-2.5 transition-colors flex items-start gap-2.5 ${
                        isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <span
                        className={`mt-0.5 shrink-0 px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${METHOD_STYLES[ep.method]}`}
                      >
                        {ep.method}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-mono text-slate-800 truncate">{ep.path.replace('/api/v1', '')}</span>
                        <span className="block text-xs text-slate-500 truncate mt-0.5">{ep.summary}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* Request & response pane */}
      <section className="lg:col-span-8 flex flex-col gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 text-xs font-mono font-semibold border rounded ${METHOD_STYLES[selected.method]}`}>
                  {selected.method}
                </span>
                <span className="text-xs font-medium text-slate-500">{selected.group}</span>
                <span className="text-xs text-slate-400">·</span>
                <span className="text-xs font-medium text-slate-600">{selected.auth}</span>
              </div>
              <p className="mt-2 text-sm text-slate-700">{selected.summary}</p>
            </div>
            <button
              type="button"
              onClick={copyCurl}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
            >
              {copiedCurl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCurl ? 'Copied curl' : 'Copy curl'}
            </button>
          </div>

          <div className="mt-4 flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              className="flex-1 px-3 py-2 text-sm font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
            <button
              type="button"
              onClick={handleSend}
              disabled={loading}
              className="inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-medium text-white bg-[#0F2942] hover:bg-[#163A5C] disabled:opacity-60 rounded-md transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              {loading ? 'Sending...' : 'Send Request'}
            </button>
          </div>

          {selected.supportsIdempotency && (
            <div className="mt-3">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Optional Idempotency-Key Header
              </label>
              <input
                type="text"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                placeholder="e.g. mobile-retry-key-123"
                className="w-full sm:w-80 px-3 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          )}

          {selected.method !== 'GET' && selected.method !== 'DELETE' && (
            <div className="mt-4">
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Request JSON Body
              </label>
              <textarea
                rows={7}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                className="w-full px-3 py-2.5 text-xs font-mono bg-slate-950 text-slate-100 rounded-md border border-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>
          )}

          {selected.auth !== 'Public' && !accessToken && (
            <p className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              Sign in first so this request automatically includes your Bearer access token.
            </p>
          )}
        </div>

        {/* Response pane */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">Response</span>
            {result && (
              <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                <span
                  className={`font-semibold ${
                    result.status >= 200 && result.status < 300
                      ? 'text-emerald-700'
                      : result.status >= 400
                        ? 'text-rose-600'
                        : 'text-slate-600'
                  }`}
                >
                  HTTP {result.status}
                </span>
                <span className="text-slate-500">{result.durationMs} ms</span>
              </div>
            )}
          </div>
          <div className="p-4 bg-slate-950 text-slate-100 max-h-[400px] overflow-auto">
            {result ? (
              <pre className="text-xs font-mono whitespace-pre-wrap break-words leading-relaxed">
                {typeof result.data === 'string'
                  ? result.data
                  : JSON.stringify(result.data, null, 2)}
              </pre>
            ) : (
              <p className="text-xs text-slate-400 font-mono">
                Click &quot;Send Request&quot; to call this live SmartAttend endpoint.
              </p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
