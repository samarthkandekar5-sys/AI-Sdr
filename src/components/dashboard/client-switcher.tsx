"use client";

import { Building2, ChevronDown, Pencil, Plus } from "lucide-react";
import type { Client } from "@/lib/supabase/types";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Props = {
  clients: Client[];
  selectedClientId: string;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onEdit: () => void;
};

export function ClientSwitcher({ clients, selectedClientId, onSelect, onCreate, onEdit }: Props) {
  const selected = clients.find((client) => client.id === selectedClientId);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={selectedClientId || undefined} onValueChange={(value) => value && onSelect(value)}>
        <SelectTrigger aria-label="Select client workspace" className="h-9 w-[230px] rounded-lg border-slate-200 bg-white">
          <Building2 className="mr-1 size-4 text-indigo-600" />
          <SelectValue placeholder="Select a workspace" />
          <ChevronDown className="ml-auto size-4 text-slate-400" />
        </SelectTrigger>
        <SelectContent>
          {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.name} · {client.company_name}</SelectItem>)}
          {!clients.length && <SelectItem value="empty" disabled>No workspaces yet</SelectItem>}
        </SelectContent>
      </Select>
      {selected && <Button variant="outline" size="sm" onClick={onEdit} className="h-9 gap-1.5 rounded-lg bg-white text-xs"><Pencil className="size-3.5" /><span className="hidden sm:inline">Edit context</span></Button>}
      <Button size="sm" onClick={onCreate} className="h-9 gap-1.5 rounded-lg bg-indigo-600 text-xs hover:bg-indigo-700"><Plus className="size-4" /><span className="hidden sm:inline">New client</span></Button>
    </div>
  );
}
