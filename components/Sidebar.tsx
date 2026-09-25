"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function Sidebar({ workspaceId, name }: { workspaceId: string; name: string }) {
  const pathname = usePathname();
  const base = `/w/${workspaceId}`;
  const links = [
    { href: base, label: "Onay kuyruğu" },
    { href: `${base}/sources`, label: "Bilgi hesapları" },
    { href: `${base}/ai`, label: "Yapay zeka API" },
    { href: `${base}/ready`, label: "Sitede / hazır" },
    { href: `${base}/bulten`, label: "Bülten" },
    { href: `${base}/accounts`, label: "Paylaşım hesapları" },
  ];

  return (
    <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-line bg-panel px-4 py-6">
      <div className="px-2">
        <p className="text-xs tracking-[0.18em] text-accent uppercase">İş akışı</p>
        <h1 className="mt-1 text-xl font-semibold">{name}</h1>
        <Link href="/" className="mt-2 inline-block text-sm text-muted hover:text-white">
          Tüm iş akışları
        </Link>
      </div>
      <nav className="mt-8 flex flex-col gap-1">
        {links.map((link) => {
          const active = pathname === link.href;
          return (
            <Link
              key={link.href}
              href={link.href}
              className={`rounded-xl px-3 py-2 text-sm ${
                active ? "bg-[#232a36] text-white" : "text-muted hover:bg-[#1a202b] hover:text-white"
              }`}
            >
              {link.label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
