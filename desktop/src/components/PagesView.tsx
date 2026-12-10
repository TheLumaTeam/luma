import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkspaceNode } from "../App";
import "./PagesView.css";

type PageFile = { path: string; name: string };

function collectPages(nodes: WorkspaceNode[], inPagesFolder = false): PageFile[] {
  const pages: PageFile[] = [];
  for (const node of nodes) {
    if (node.type === "folder") pages.push(...collectPages(node.children, inPagesFolder || node.path === "pages"));
    else if (inPagesFolder && /\.html?$/i.test(node.name)) pages.push({ path: node.path, name: node.name });
  }
  return pages.sort((a, b) => a.path.localeCompare(b.path));
}

export default function PagesView({ compact = false }: { compact?: boolean }) {
  const [files, setFiles] = useState<PageFile[]>([]);
  const [cacheDirectory, setCacheDirectory] = useState("");
  const [selected, setSelected] = useState("");
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [tree, directory] = await Promise.all([window.luma.listCacheFiles(), window.luma.getCacheDirectory()]);
      const next = collectPages(tree);
      setCacheDirectory(directory);
      setFiles(next);
      setSelected((current) => next.some((file) => file.path === current) ? current : next[0]?.path ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!selected) { setSource(""); return; }
    let active = true;
    setSource("");
    setLoading(true);
    setError("");
    window.luma.readCacheFile(selected).then((html) => {
      if (active) setSource(html);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selected, revision]);

  useEffect(() => {
    const timer = window.setInterval(async () => {
      try {
        const latest = collectPages(await window.luma.listCacheFiles());
        setFiles(latest);
        setSelected((current) => latest.some((file) => file.path === current) ? current : latest[0]?.path ?? "");
        if (selected && latest.some((file) => file.path === selected)) {
          const html = await window.luma.readCacheFile(selected);
          setSource((current) => current === html ? current : html);
        }
      } catch { /* Keep the last preview visible while the workspace is changing. */ }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [selected]);

  const selectedFile = useMemo(() => files.find((file) => file.path === selected) ?? null, [files, selected]);

  return <section className="luma-pages-view" data-compact={compact} aria-label="Pages">
    <aside className="luma-pages-list">
      <header><div><span className="luma-kicker">LUMA CACHE</span><h2>Pages</h2></div><button type="button" onClick={() => void refresh()} aria-label="Refresh pages" title="Refresh pages">↻</button></header>
      <p className="luma-pages-path" title={cacheDirectory}>{cacheDirectory ? `${cacheDirectory}/pages` : "Loading cache location…"}</p>
      <div className="luma-pages-files">
        {loading && files.length === 0 ? <p className="luma-pages-empty">Looking for HTML pages…</p>
          : error && files.length === 0 ? <p className="luma-pages-empty" role="alert">{error}</p>
          : files.length ? files.map((file) => <button key={file.path} type="button" data-active={selected === file.path} onClick={() => setSelected(file.path)}>
              <span className="luma-pages-file-icon">◫</span><span><strong>{file.name}</strong><small>{file.path}</small></span>
            </button>) : <p className="luma-pages-empty">No pages yet. Ask an agent to save an HTML page under <code>pages/</code> in the Luma cache.</p>}
      </div>
      <footer><span>{files.length} {files.length === 1 ? "page" : "pages"}</span><span>Stored in cache</span></footer>
    </aside>
    <div className="luma-pages-preview">
      <header><div className="min-w-0"><strong>{selectedFile?.name ?? "Page preview"}</strong>{selectedFile && <span title={selectedFile.path}>{selectedFile.path}</span>}</div><div className="luma-pages-preview-actions"><span><i /> Live preview</span><button type="button" disabled={!selected || loading} onClick={() => setRevision((value) => value + 1)}>Reload</button></div></header>
      {error && <div className="luma-pages-error" role="alert">{error}</div>}
      {selected && !loading && !error ? <iframe key={`${selected}:${revision}`} title={`Preview of ${selectedFile?.name ?? "page"}`} sandbox="allow-scripts allow-forms" srcDoc={source} />
        : <div className="luma-pages-placeholder"><div className="luma-pages-placeholder-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3.75h7l4 4V20a.75.75 0 0 1-.75.75h-10.5A.75.75 0 0 1 6 20V4.5a.75.75 0 0 1 .75-.75Z"/><path d="M14 4v4h4M9 13h6M9 16.5h6"/></svg></div><h1>Your pages, in Luma.</h1><p>Pages saved to Luma's cache appear here with an interactive preview.</p>{!files.length && <button type="button" onClick={() => void refresh()}>Refresh cache</button>}</div>}
    </div>
  </section>;
}
