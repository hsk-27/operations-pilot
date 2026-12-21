import type { ReactNode } from 'react';
import type { OrderStatus, Role } from '../types/api';

type BadgeTone = 'slate' | 'emerald' | 'amber' | 'red' | 'blue' | 'indigo';

const toneClasses: Record<BadgeTone, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-700 ring-red-200',
  blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
};

export function Badge({ tone = 'slate', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${toneClasses[tone]}`}
    >
      {children}
    </span>
  );
}

export function RoleBadge({ role }: { role: Role }) {
  const tone: BadgeTone =
    role === 'ADMIN' ? 'indigo' : role === 'OPERATOR' ? 'blue' : 'slate';
  return <Badge tone={tone}>{role}</Badge>;
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const tone: BadgeTone =
    status === 'FULFILLED'
      ? 'emerald'
      : status === 'CONFIRMED'
        ? 'blue'
        : status === 'CANCELLED'
          ? 'red'
          : 'amber';
  return <Badge tone={tone}>{status}</Badge>;
}

export function StockBadge({ stock, threshold }: { stock: number; threshold: number }) {
  if (stock === 0) {
    return <Badge tone="red">Out of stock</Badge>;
  }
  if (stock <= threshold) {
    return <Badge tone="amber">Low stock</Badge>;
  }
  return <Badge tone="emerald">Healthy</Badge>;
}
