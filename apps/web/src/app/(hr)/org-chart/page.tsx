'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { fetcher, qs } from '@/lib/api';
import { useCompanies } from '@/lib/hooks';
import { Alert, Card, Loading, PageHeader, Select } from '@/components/ui';

interface Node { id: string; employeeNo: string; name: string; title: string; department: string; company: string; parentId: string | null }
interface Chart { nodes: Node[]; vacancies: { positionId: string; title: string; department: string; company: string; open: number }[] }

function Branch({ node, children, depth, expanded, toggle }: { node: Node; children: Map<string, Node[]>; depth: number; expanded: Set<string>; toggle: (id: string) => void }) {
  const kids = children.get(node.id) ?? [];
  const open = expanded.has(node.id);
  return (
    <li>
      <div className="flex items-center gap-2 rounded-md py-1.5 pr-2 hover:bg-slate-50" style={{ paddingLeft: depth * 22 }}>
        {kids.length ? (
          <button onClick={() => toggle(node.id)} className="text-slate-400 hover:text-slate-700" aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open}>
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        ) : (
          <span className="w-4" />
        )}
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy-50 text-[11px] font-semibold text-navy-700">{node.name.split(' ').map((s) => s[0]).slice(0, 2).join('')}</span>
        <Link href={`/employees/${node.id}`} className="font-medium text-slate-900 hover:text-navy-700 hover:underline">{node.name}</Link>
        <span className="truncate text-sm text-slate-500">{node.title} · {node.department}</span>
        {kids.length > 0 && <span className="ml-auto rounded-full bg-slate-100 px-2 text-xs text-slate-600">{kids.length} direct</span>}
      </div>
      {open && kids.length > 0 && (
        <ul>
          {kids.map((k) => <Branch key={k.id} node={k} children={children} depth={depth + 1} expanded={expanded} toggle={toggle} />)}
        </ul>
      )}
    </li>
  );
}

export default function OrgChartPage() {
  const { data: companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const effective = companyId || (companies?.length === 1 ? companies[0].id : companies?.find((c) => c.type === 'PARENT')?.id ?? '');
  const { data, error } = useSWR<Chart>(effective ? `/employees/org-chart${qs({ companyId: effective })}` : null, fetcher);
  const { roots, children } = useMemo(() => {
    const children = new Map<string, Node[]>();
    const roots: Node[] = [];
    for (const n of data?.nodes ?? []) {
      if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
      else roots.push(n);
    }
    roots.sort((a, b) => (children.get(b.id)?.length ?? 0) - (children.get(a.id)?.length ?? 0));
    return { roots, children };
  }, [data]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <>
      <PageHeader
        title="Organization chart"
        subtitle="Reporting lines from each employee's immediate supervisor, with open positions."
        actions={
          <>
            {(companies?.length ?? 0) > 1 && <div className="w-52"><Select ariaLabel="Company" value={effective} onChange={(v) => { setCompanyId(v); setExpanded(new Set()); }} options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} /></div>}
            <button className="btn-secondary" onClick={() => setExpanded(new Set(data?.nodes.map((n) => n.id)))}>Expand all</button>
            <button className="btn-secondary" onClick={() => setExpanded(new Set())}>Collapse</button>
          </>
        }
      />
      {error && <Alert>{error.message}</Alert>}
      {!data ? <Loading /> : (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card title={`${data.nodes.length} people`} className="lg:col-span-2" bodyClass="p-3">
            <ul>{roots.map((r) => <Branch key={r.id} node={r} children={children} depth={0} expanded={expanded} toggle={toggle} />)}</ul>
          </Card>
          <Card title={`Open positions (${data.vacancies.reduce((n, v) => n + v.open, 0)})`} bodyClass="p-0">
            <ul className="divide-y divide-slate-100 text-sm">
              {data.vacancies.length === 0 && <li className="px-5 py-4 text-slate-500">No vacancies.</li>}
              {data.vacancies.map((v) => (
                <li key={v.positionId} className="flex items-center justify-between px-5 py-2.5">
                  <span>{v.title}<span className="block text-xs text-slate-500">{v.department}</span></span>
                  <span className="rounded-full bg-amber-50 px-2 text-xs font-medium text-amber-800">{v.open} open</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </>
  );
}
