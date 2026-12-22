"use client";

import { useActionState, useState, useTransition } from "react";
import {
  exportFleetSetup,
  importFleetSetup,
  saveDocument,
  saveFleetSettings,
  saveVehicleDriver,
} from "@/app/db/actions/qalifleet-actions";
import { Alert, Badge, Btn, Card, DataTable, Input, Modal, SectionHeader, Select, Tabs, fmt } from "@/components/erp-ui";

const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-KE", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const STATE = { expired: ["red", "Expired"], due: ["amber", "Due soon"], ok: ["green", "In date"], none: ["default", "No date"] };

function Result({ state }) {
  if (state?.error) return <Alert type="error">{state.error}</Alert>;
  if (state?.success) return <Alert type="success">{state.message}</Alert>;
  return null;
}

function DriverForm({ vehicle, people, onClose }) {
  const [state, action, pending] = useActionState(saveVehicleDriver, {});
  const names = people.includes(vehicle.driver) || !vehicle.driver ? people : [vehicle.driver, ...people];
  return (
    <Modal title={`${vehicle.kind === "truck" ? "Driver" : "Operator"} of ${vehicle.id}`} onClose={onClose} width={460}>
      <Result state={state} />
      {state?.success ? (
        <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
      ) : (
        <form action={action}>
          <input type="hidden" name="vehicle" value={vehicle.id} />
          <Select
            name="driver"
            label="Who"
            defaultValue={vehicle.driver}
            options={[{ value: "", label: "Nobody" }, ...names.map((n) => ({ value: n, label: people.includes(n) ? n : `${n} (not a QaliSuite user)` }))]}
          />
          <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 0 }}>
            On the phone, this person sees the driver pages for {vehicle.id}. They sign in with their QaliSuite password on their own phone, or with a PIN on a company phone.
          </p>
          <div style={{ textAlign: "right" }}><Btn type="submit" disabled={pending}>Save</Btn></div>
        </form>
      )}
    </Modal>
  );
}

function DocumentForm({ doc, vehicles, types, onClose }) {
  const [state, action, pending] = useActionState(saveDocument, {});
  const items = doc?.item && !types.includes(doc.item) ? [doc.item, ...types] : types;
  return (
    <Modal title={doc ? `${doc.item} · ${doc.owner}` : "Add a document"} onClose={onClose} width={500}>
      <Result state={state} />
      {state?.success ? (
        <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
      ) : (
        <form action={action}>
          <input type="hidden" name="id" value={doc?.id ?? ""} />
          <Select name="owner" label="Vehicle" required defaultValue={doc?.owner ?? ""} options={[{ value: "", label: "Choose" }, ...vehicles.map((v) => ({ value: v.id, label: `${v.id} · ${v.reg} · ${v.name}` }))]} />
          {items.length ? (
            <Select name="item" label="Document" required defaultValue={doc?.item ?? ""} options={[{ value: "", label: "Choose" }, ...items]} />
          ) : (
            <Input name="item" label="Document" required defaultValue={doc?.item} />
          )}
          <Input name="ref" label="Reference or certificate number" defaultValue={doc?.ref} />
          <Input name="expires" type="date" label="Ends" required defaultValue={doc?.expires ?? ""} />
          <Input name="notes" label="Notes" defaultValue={doc?.notes} />
          <div style={{ textAlign: "right" }}><Btn type="submit" disabled={pending}>Save</Btn></div>
        </form>
      )}
    </Modal>
  );
}

function SettingsForm({ settings }) {
  const [state, action, pending] = useActionState(saveFleetSettings, {});
  return (
    <form action={action} style={{ maxWidth: 520 }}>
      <Result state={state} />
      <Input name="currency" label="Currency" defaultValue={settings.currency} required />
      <Input name="docAlertDays" type="number" min={0} max={365} label="Warn this many days before a document ends" defaultValue={settings.docAlertDays} required />
      <Input name="maxDriveHours" type="number" min={1} max={24} step={0.5} label="Most hours of driving a day" defaultValue={settings.maxDriveHours} required />
      <Input name="breakAfterHours" type="number" min={0.5} max={24} step={0.5} label="Break after this many hours" defaultValue={settings.breakAfterHours} required />
      <Input name="shiftHours" type="number" min={1} max={24} step={0.5} label="Shift length, hours" defaultValue={settings.shiftHours} required />
      <Btn type="submit" disabled={pending}>Save settings</Btn>
    </form>
  );
}

function LoadForm({ hasSetup }) {
  const [state, action, pending] = useActionState(importFleetSetup, {});
  const [exporting, start] = useTransition();
  const download = () =>
    start(async () => {
      const text = await exportFleetSetup();
      if (!text) return;
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `qalifleet-setup-${new Date().toISOString().slice(0, 10)}.json` });
      a.click();
      URL.revokeObjectURL(url);
    });
  return (
    <div style={{ maxWidth: 620 }}>
      <Result state={state} />
      <p style={{ fontSize: 13, marginTop: 0 }}>
        Load the whole fleet from a QaliFleet file: the prototype&apos;s saved data, or a file downloaded here. It replaces the trucks, machines,
        drivers, documents and settings the phones start from. Records drivers already sent are kept, and the phones apply them again on top.
        PINs and passwords in the file are dropped.
      </p>
      <form action={action} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 14 }}>
        <input type="file" name="file" accept="application/json,.json" required />
        <Btn type="submit" variant={hasSetup ? "outline" : "primary"} disabled={pending}>{hasSetup ? "Replace the setup" : "Load the setup"}</Btn>
      </form>
      {hasSetup && <Btn variant="ghost" disabled={exporting} onClick={download}>Download the setup</Btn>}
    </div>
  );
}

export default function SetupBoard({ setup, vehicles, documents, documentTypes, settings, people }) {
  const [tab, setTab] = useState(setup ? "vehicles" : "load");
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  const known = new Set(people);

  const vehicleRows = vehicles.map((v) => [
    <strong key="i">{v.id}</strong>,
    v.kind === "truck" ? "Truck" : "Machine",
    v.reg || "—",
    v.name || "—",
    v.driver ? (known.has(v.driver) ? v.driver : <span key="d">{v.driver} <Badge variant="amber">not a user</Badge></span>) : <Badge variant="default">Nobody</Badge>,
    <Btn key="e" size="sm" variant="ghost" onClick={() => setDialog({ type: "driver", vehicle: v })}>Change</Btn>,
  ]);

  const docRows = documents
    .slice()
    .sort((a, b) => String(a.expires ?? "9999").localeCompare(String(b.expires ?? "9999")))
    .map((d) => {
      const [variant, label] = STATE[d.state] ?? STATE.none;
      return [
        d.owner,
        d.item,
        d.ref || "—",
        fmt.date(d.expires),
        <Badge key="s" variant={variant}>{label}</Badge>,
        <Btn key="e" size="sm" variant="ghost" onClick={() => setDialog({ type: "doc", doc: d })}>Edit</Btn>,
      ];
    });

  return (
    <>
      {setup ? (
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 0 }}>
          Version {setup.version}, saved by {setup.updatedByName} on {when(setup.updatedAt)}. Every save here makes the phones reload it.
        </p>
      ) : (
        <Alert type="warning">There is no fleet setup yet, so the phones have nothing to start from. Load one below.</Alert>
      )}
      <Tabs
        tabs={[
          ...(setup
            ? [
                { id: "vehicles", label: `Trucks and machines (${vehicles.length})` },
                { id: "documents", label: `Documents (${documents.length})` },
                { id: "settings", label: "Settings" },
              ]
            : []),
          { id: "load", label: setup ? "Load or download" : "Load the setup" },
        ]}
        active={tab}
        setActive={setTab}
      />
      <Card style={tab === "vehicles" || tab === "documents" ? { padding: 0 } : undefined}>
        {tab === "vehicles" && (
          <>
            <div style={{ padding: "16px 18px 0" }}>
              <SectionHeader title="Trucks and machines" sub="A person is a driver on the phone when they are named here. Use their name exactly as it is in QaliSuite." />
            </div>
            <DataTable headers={["ID", "Kind", "Registration", "Make", "Driver / operator", ""]} rows={vehicleRows} empty="No trucks or machines." />
          </>
        )}
        {tab === "documents" && (
          <>
            <div style={{ padding: "16px 18px 0" }}>
              <SectionHeader
                title="Documents"
                sub="Certificates, licences and inspections, with the date each ends. Drivers renew them from the phone."
                action={<Btn onClick={() => setDialog({ type: "doc", doc: null })}>Add a document</Btn>}
              />
            </div>
            <DataTable headers={["Vehicle", "Document", "Reference", "Ends", "", ""]} rows={docRows} empty="No documents." />
          </>
        )}
        {tab === "settings" && <SettingsForm settings={settings} />}
        {tab === "load" && <LoadForm hasSetup={Boolean(setup)} />}
      </Card>
      {dialog?.type === "driver" && <DriverForm vehicle={dialog.vehicle} people={people} onClose={close} />}
      {dialog?.type === "doc" && <DocumentForm doc={dialog.doc} vehicles={vehicles} types={documentTypes} onClose={close} />}
    </>
  );
}
