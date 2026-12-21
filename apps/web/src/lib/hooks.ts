'use client';
import useSWR from 'swr';
import { fetcher } from './api';
import type { Company, Department, DocumentType, Location, Lookup, Me, SalaryGrade } from './types';

export function useMe() {
  const { data, error, isLoading, mutate } = useSWR<Me>('/auth/me', fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const can = (p: string) => !!data?.permissions.includes(p);
  return { me: data, error, isLoading, mutate, can };
}

export function useLookups() {
  const { data } = useSWR<Lookup[]>('/lookups', fetcher, { revalidateOnFocus: false });
  const list = (category: string) => (data ?? []).filter((l) => l.category === category && l.isActive);
  const label = (category: string, code: string | null | undefined) => (code ? (data ?? []).find((l) => l.category === category && l.code === code)?.label ?? code : '—');
  return { lookups: data ?? [], list, label };
}

export function useCompanies(enabled = true) {
  return useSWR<Company[]>(enabled ? '/companies' : null, fetcher, { revalidateOnFocus: false });
}

export function useDepartments(companyId?: string) {
  return useSWR<Department[]>(companyId ? `/departments?companyId=${companyId}` : '/departments', fetcher, { revalidateOnFocus: false });
}

export function useLocations(companyId?: string) {
  return useSWR<Location[]>(companyId ? `/locations?companyId=${companyId}` : '/locations', fetcher, { revalidateOnFocus: false });
}

export function useDocumentTypes() {
  return useSWR<DocumentType[]>('/document-types', fetcher, { revalidateOnFocus: false });
}

export function useSalaryGrades() {
  return useSWR<SalaryGrade[]>('/salary-grades', fetcher, { revalidateOnFocus: false });
}
