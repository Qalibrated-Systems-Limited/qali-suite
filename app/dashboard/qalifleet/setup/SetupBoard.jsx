"use client";

import { useActionState, useState, useTransition } from "react";
import {
  exportFleetSetup,
  importFleetSetup,
  registerDriver,
  removeFleetDriver,
  retireVehicleRecord,
  saveDocument,
  saveFleetSettings,
  saveVehicleDriver,
  saveVehicleRecord,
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
  const known = people.map((p) => p.name);
  const names = known.includes(vehicle.driver) || !vehicle.driver ? known : [vehicle.driver, ...known];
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
            options={[{ value: "", label: "Nobody" }, ...names.map((n) => ({ value: n, label: known.includes(n) ? n : `${n} (not a QaliSuite user)` }))]}
          />
          <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 0 }}>
            On the phone, this person sees the driver pages for {vehicle.id}. A person drives one vehicle: choosing someone who drives another moves them here.
          </p>
          <div style={{ textAlign: "right" }}><Btn type="submit" disabled={pending}>Save</Btn></div>
        </form>
      )}
    </Modal>
  );
}

const TRUCK_USES = ["Tipper / aggregates", "Long haul / trailer", "Water bowser", "Flatbed", "Tanker", "Other"];
const MACHINE_TYPES = ["Excavator", "Grader", "Roller", "Backhoe loader", "Wheel loader", "Dozer", "Crane", "Forklift", "Generator", "Other"];

function VehicleForm({ vehicle, people, onClose }) {
  const [state, action, pending] = useActionState(saveVehicleRecord, {});
  const isNew = !vehicle;
  const [kind, setKind] = useState(vehicle?.kind ?? "truck");
  const truck = kind === "truck";
  return (
    <Modal title={isNew ? "Register a vehicle" : `${vehicle.id} · ${vehicle.reg || vehicle.name}`} onClose={onClose} width={560}>
      <Result state={state} />
      {state?.success ? (
        <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
      ) : (
        <form action={action}>
          <input type="hidden" name="isNew" value={isNew ? "1" : "0"} />
          <input type="hidden" name="kind" value={kind} />
          {isNew && (
            <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
              {[["truck", "Truck"], ["machine", "Machine or plant"]].map(([k, label]) => (
                <Btn key={k} size="sm" variant={kind === k ? "primary" : "ghost"} onClick={() => setKind(k)}>{label}</Btn>
              ))}
            </div>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
            {isNew ? (
              <Input name="id" label="Fleet ID" required placeholder={truck ? "e.g. T-05" : "e.g. EX-02"} note="What drivers and records call it. It cannot change later." />
            ) : (
              <>
                <input type="hidden" name="id" value={vehicle.id} />
                <Input label="Fleet ID" value={vehicle.id} readOnly note="Records point at this, so it stays." />
              </>
            )}
            <Input name="reg" label="Registration" required={truck} defaultValue={vehicle?.reg} placeholder={truck ? "e.g. KDA 123A" : "If it has one"} />
            {truck ? (
              <>
                <Input name="make" label="Make and model" defaultValue={vehicle?.make} placeholder="e.g. Isuzu FVZ" />
                <Input name="year" type="number" min={1950} max={2100} label="Year" defaultValue={vehicle?.year ?? ""} />
                <Select name="use" label="Used for" defaultValue={vehicle?.use || TRUCK_USES[0]} options={vehicle?.use && !TRUCK_USES.includes(vehicle.use) ? [vehicle.use, ...TRUCK_USES] : TRUCK_USES} />
                <Input name="capacity" type="number" min={0} step={0.5} label="Load capacity (tonnes)" defaultValue={vehicle?.capacity ?? ""} />
                <Input name="serviceKm" type="number" min={0} step={500} label="Service every (km)" defaultValue={vehicle?.serviceKm ?? ""} placeholder="e.g. 10000" />
              </>
            ) : (
              <>
                <Select name="type" label="Kind of machine" required defaultValue={vehicle?.type || MACHINE_TYPES[0]} options={vehicle?.type && !MACHINE_TYPES.includes(vehicle.type) ? [vehicle.type, ...MACHINE_TYPES] : MACHINE_TYPES} />
                <Input name="make" label="Make" defaultValue={vehicle?.make} placeholder="e.g. Komatsu" />
                <Input name="model" label="Model" defaultValue={vehicle?.model} placeholder="e.g. PC210" />
                <Input name="owner" label="Owner" defaultValue={vehicle?.owner} placeholder="e.g. QSL, or the hire company" />
              </>
            )}
            <Select name="status" label="Status" defaultValue={vehicle?.status && !vehicle.retired ? vehicle.status : "Active"} options={["Active", "In workshop", "On hire", "Standby"]} />
            {isNew && (
              <Select name="driver" label={truck ? "Driver" : "Operator"} defaultValue="" options={[{ value: "", label: "Nobody yet" }, ...people.map((p) => ({ value: p.name, label: p.name }))]} />
            )}
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn type="submit" disabled={pending}>{isNew ? "Register" : "Save"}</Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

function RetireForm({ vehicle, onClose }) {
  const [state, action, pending] = useActionState(retireVehicleRecord, {});
  const restore = vehicle.retired;
  return (
    <Modal title={restore ? `Bring ${vehicle.id} back into use` : `Retire ${vehicle.id}`} onClose={onClose} width={460}>
      <Result state={state} />
      {state?.success ? (
        <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
      ) : (
        <form action={action}>
          <input type="hidden" name="id" value={vehicle.id} />
          <input type="hidden" name="action" value={restore ? "restore" : "retire"} />
          {restore ? (
            <p style={{ fontSize: 13, marginTop: 0 }}>It is offered on the phones again. Give it a driver afterwards.</p>
          ) : (
            <>
              <p style={{ fontSize: 13, marginTop: 0 }}>
                Nobody can drive it on the phones any more{vehicle.driver ? `, and ${vehicle.driver} is taken off it` : ""}. Its trips, fuel and documents are kept.
              </p>
              <Input name="reason" label="Why?" placeholder="e.g. Sold, Written off" required />
            </>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn type="submit" variant={restore ? "primary" : "danger"} disabled={pending}>{restore ? "Bring it back" : "Retire"}</Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

function RegisterDriverForm({ people, drivers, vehicles, onClose }) {
  const [state, action, pending] = useActionState(registerDriver, {});
  const [who, setWho] = useState("new");
  const already = new Set(drivers.map((d) => d.name.toLowerCase()));
  const choosable = people.filter((p) => !already.has(p.name.toLowerCase()));
  const free = vehicles.filter((v) => !v.retired);
  return (
    <Modal title="Register a driver or operator" onClose={onClose} width={560}>
      <Result state={state} />
      {state?.success ? (
        <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
      ) : (
        <form action={action} autoComplete="off">
          <input type="hidden" name="who" value={who} />
          <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
            {[["new", "New person"], ["existing", "Someone already in QaliSuite"]].map(([k, label]) => (
              <Btn key={k} size="sm" variant={who === k ? "primary" : "ghost"} onClick={() => setWho(k)}>{label}</Btn>
            ))}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
            {who === "new" ? (
              <>
                <Input name="name" label="Full name" required placeholder="As on their licence" />
                <Input name="email" type="email" label="Email (if they have one)" note="With an email they can also use their own phone. Without one, they sign in with a PIN on a company phone." />
              </>
            ) : (
              <div style={{ gridColumn: "1 / -1" }}>
                <Select name="userId" label="Person" required options={[{ value: "", label: choosable.length ? "Choose" : "Everyone is a driver already" }, ...choosable.map((p) => ({ value: p.id, label: p.name }))]} />
              </div>
            )}
            <Input name="phone" label="Mobile number" placeholder="e.g. 0712 345 678" />
            <Input name="licenceNo" label="Driving licence number" />
            <Input name="licenceExpires" type="date" label="Licence ends" note="The phones remind them before it ends." />
            <Select name="vehicle" label="Drives" defaultValue="" options={[{ value: "", label: "No vehicle yet" }, ...free.map((v) => ({ value: v.id, label: `${v.id} · ${v.reg || v.name}${v.driver ? ` (now ${v.driver})` : ""}` }))]} />
            <Input name="pin" type="password" label="PIN for company phones (4 to 6 digits)" note="Optional. Tell them in person." />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn type="submit" disabled={pending}>Register</Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

function RemoveDriverForm({ driver, onClose }) {
  const [state, action, pending] = useActionState(removeFleetDriver, {});
  return (
    <Modal title={`Remove ${driver.name} from the fleet`} onClose={onClose} width={460}>
      <Result state={state} />
      {state?.success ? (
        <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
      ) : (
        <form action={action}>
          <input type="hidden" name="name" value={driver.name} />
          <p style={{ fontSize: 13, marginTop: 0 }}>
            They are taken off {driver.vehicle ?? "the phones' list"} and their PIN stops working. Their QaliSuite account and everything they recorded stay.
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn type="submit" variant="danger" disabled={pending}>Remove</Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

function DocumentForm({ doc, vehicles, drivers, types, onClose }) {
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
          <Select
            name="owner"
            label="Vehicle or driver"
            required
            defaultValue={doc?.owner ?? ""}
            options={[
              { value: "", label: "Choose" },
              ...vehicles.map((v) => ({ value: v.id, label: `${v.id} · ${v.reg || v.name}` })),
              ...drivers.map((x) => ({ value: x.name, label: `Driver: ${x.name}` })),
            ]}
          />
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

export default function SetupBoard({ setup, vehicles, drivers, documents, documentTypes, settings, people }) {
  const [tab, setTab] = useState("vehicles");
  const [dialog, setDialog] = useState(null);
  const [showRetired, setShowRetired] = useState(false);
  const close = () => setDialog(null);
  const known = new Set(people.map((p) => p.name));
  const retiredCount = vehicles.filter((v) => v.retired).length;

  const vehicleRows = vehicles
    .filter((v) => showRetired || !v.retired)
    .map((v) => [
      <strong key="i">{v.id}</strong>,
      v.kind === "truck" ? "Truck" : "Machine",
      v.reg || "—",
      v.name || "—",
      v.retired ? (
        <Badge key="s" variant="default">Retired</Badge>
      ) : v.driver ? (
        known.has(v.driver) ? v.driver : <span key="d">{v.driver} <Badge variant="amber">not a user</Badge></span>
      ) : (
        <Badge key="n" variant="amber">No driver</Badge>
      ),
      <div key="e" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {!v.retired && <Btn size="sm" variant="ghost" onClick={() => setDialog({ type: "driver", vehicle: v })}>Driver</Btn>}
        {!v.retired && <Btn size="sm" variant="ghost" onClick={() => setDialog({ type: "vehicle", vehicle: v })}>Edit</Btn>}
        <Btn size="sm" variant="ghost" onClick={() => setDialog({ type: "retire", vehicle: v })}>{v.retired ? "Bring back" : "Retire"}</Btn>
      </div>,
    ]);

  const driverRows = drivers.map((d) => {
    const [variant, label] = d.licence ? STATE[d.licence.state] ?? STATE.none : ["default", "No licence date"];
    return [
      <div key="n">
        <strong>{d.name}</strong>
        {!d.userId && <div><Badge variant="amber">not a QaliSuite user</Badge></div>}
        {d.email && <div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{d.email}</div>}
      </div>,
      d.vehicle ?? <Badge key="v" variant="amber">No vehicle</Badge>,
      d.phone || "—",
      <div key="l">
        <Badge variant={variant}>{label}</Badge>
        {d.licence?.expires && <div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{fmt.date(d.licence.expires)}</div>}
      </div>,
      d.hasPin ? <Badge key="p" variant="green">PIN set</Badge> : <Badge key="p" variant="default">No PIN</Badge>,
      <Btn key="r" size="sm" variant="ghost" onClick={() => setDialog({ type: "removeDriver", driver: d })}>Remove</Btn>,
    ];
  });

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

  const flat = tab === "vehicles" || tab === "drivers" || tab === "documents";
  return (
    <>
      {setup ? (
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 0 }}>
          Version {setup.version}, saved by {setup.updatedByName} on {when(setup.updatedAt)}. Every save here makes the phones reload it.
        </p>
      ) : (
        <Alert type="info">No fleet yet. Register your trucks, machines and drivers here, or load a QaliFleet file under Load or download.</Alert>
      )}
      <Tabs
        tabs={[
          { id: "vehicles", label: `Vehicles (${vehicles.length - retiredCount})` },
          { id: "drivers", label: `Drivers (${drivers.length})` },
          { id: "documents", label: `Documents (${documents.length})` },
          { id: "settings", label: "Settings" },
          { id: "load", label: "Load or download" },
        ]}
        active={tab}
        setActive={setTab}
      />
      <Card style={flat ? { padding: 0 } : undefined}>
        {tab === "vehicles" && (
          <>
            <div style={{ padding: "16px 18px 0" }}>
              <SectionHeader
                title="Trucks and machines"
                sub="Each vehicle has one driver or operator. They see its pages on the phone."
                action={<Btn onClick={() => setDialog({ type: "vehicle", vehicle: null })}>Register a vehicle</Btn>}
              />
              {retiredCount > 0 && (
                <label style={{ fontSize: 12, display: "inline-flex", gap: 6, alignItems: "center", marginBottom: 10 }}>
                  <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show {retiredCount} retired
                </label>
              )}
            </div>
            <DataTable headers={["ID", "Kind", "Registration", "Make", "Driver / operator", ""]} rows={vehicleRows} empty="No vehicles yet. Register the first one." />
          </>
        )}
        {tab === "drivers" && (
          <>
            <div style={{ padding: "16px 18px 0" }}>
              <SectionHeader
                title="Drivers and operators"
                sub="Everyone who signs in on the QaliFleet phones as a driver. Registering a new person makes them a QaliSuite user too."
                action={<Btn onClick={() => setDialog({ type: "registerDriver" })}>Register a driver</Btn>}
              />
            </div>
            <DataTable headers={["Name", "Drives", "Mobile", "Licence", "PIN", ""]} rows={driverRows} empty="No drivers yet. Register the first one." />
          </>
        )}
        {tab === "documents" && (
          <>
            <div style={{ padding: "16px 18px 0" }}>
              <SectionHeader
                title="Documents"
                sub="Certificates, licences and inspections, with the date each ends. Drivers renew them from the phone."
                action={<Btn onClick={() => setDialog({ type: "doc", doc: null })} disabled={!vehicles.length && !drivers.length}>Add a document</Btn>}
              />
            </div>
            <DataTable headers={["Vehicle or driver", "Document", "Reference", "Ends", "", ""]} rows={docRows} empty="No documents." />
          </>
        )}
        {tab === "settings" && <SettingsForm settings={settings} />}
        {tab === "load" && <LoadForm hasSetup={Boolean(setup)} />}
      </Card>
      {dialog?.type === "driver" && <DriverForm vehicle={dialog.vehicle} people={people} onClose={close} />}
      {dialog?.type === "vehicle" && <VehicleForm vehicle={dialog.vehicle} people={people} onClose={close} />}
      {dialog?.type === "retire" && <RetireForm vehicle={dialog.vehicle} onClose={close} />}
      {dialog?.type === "registerDriver" && <RegisterDriverForm people={people} drivers={drivers} vehicles={vehicles} onClose={close} />}
      {dialog?.type === "removeDriver" && <RemoveDriverForm driver={dialog.driver} onClose={close} />}
      {dialog?.type === "doc" && <DocumentForm doc={dialog.doc} vehicles={vehicles.filter((v) => !v.retired)} drivers={drivers} types={documentTypes} onClose={close} />}
    </>
  );
}
