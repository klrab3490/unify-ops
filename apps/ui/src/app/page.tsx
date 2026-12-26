import Image from "next/image";
import { ConnectionStatus } from "@/components/ConnectionStatus";

export default function Home() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <div className="flex items-center gap-3">
        <Image src="/logo.svg" alt="Unify Ops logo" width={36} height={36} priority />
        <h1 className="text-2xl font-semibold tracking-tight">Unify Ops</h1>
      </div>
      <p className="mt-2 mb-8 text-zinc-600">One place for Odoo, Zoho and the rest of your business tools.</p>
      <ConnectionStatus />
    </main>
  );
}
