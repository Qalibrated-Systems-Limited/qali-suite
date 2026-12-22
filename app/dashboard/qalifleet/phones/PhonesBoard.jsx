"use client";

import { useActionState, useState, useTransition } from "react";
import {
  clearDriverPin,
  registerSharedDevice,
  reissueEnrolmentCode,
  revokeMobileDevice,
  setDriverPin,
} from "@/app/db/actions/mobile-device-actions";
import { Alert, Badge, Btn, Card, DataTable, Input, Modal, SectionHeader, Select, StatGrid } from "@/components/erp-ui";

const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-KE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

const STATUS = { active: ["green", "In use"], pending: ["amber", "Waiting to be set up"], revoked: ["default", "Removed"] };

/** The code is shown once and never stored here. */
function CodeBox({ code, expiresAt }) {
  return (
    <div style={{ border: "2px dashed var(--erp-amber)", borderRadius: 10, padding: 16, textAlign: "center", marginBottom: 14 }}>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Enter this on the phone: Connect this phone to the QaliSuite server → Company phone</div>
      <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: 4, fontFamily: "monospace", margin: "8px 0" }}>{code}</div>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Works once, until {when(expiresAt)}. It is not shown again.</div>
    </div>
  );
}

function RegisterPhone({ onClose }) {
  const [state, action, pending] = useActionState(registerSharedDevice, {});
  return (
    <Modal title="Register a company phone" onClose={onClose} width={480}>
      {state?.enrolmentCode ? (
        <>
          <Alert type="success">{state.message}</Alert>
          <CodeBox code={state.enrolmentCode} expiresAt={state.expiresAt} />
          <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
        </>
      ) : (
        <form action={action}>
          {state?.error && <Alert type="error">{state.error}</Alert>}
          <Input name="label" label="Name the phone" placeholder="e.g. T-01 cab phone" required note="Drivers sign in on a company phone with their name and PIN." />
          <div style={{ textAlign: "right" }}><Btn type="submit" disabled={pending}>Register and get the code</Btn></div>
        </form>
      )}
    </Modal>
  );
}

function RemovePhone({ device, onClose }) {
  const [state, action, pending] = useActionState(revokeMobileDevice, {});
  return (
    <Modal title={`Remove ${device.label}`} onClose={onClose} width={460}>
      {state?.success ? (
        <>
          <Alert type="success">{state.message}</Alert>
          <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
        </>
      ) : (
        <form action={action}>
          <input type="hidden" name="deviceId" value={device.id} />
          {state?.error && <Alert type="error">{state.error}</Alert>}
          <p style={{ fontSize: 13, marginTop: 0 }}>Everyone signed in on it is signed out, and it cannot sign in again. Entries already sent are kept.</p>
          <Input name="reason" label="Why?" placeholder="e.g. Phone lost" required />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn type="submit" variant="danger" disabled={pending}>Remove the phone</Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

function NewCode({ device, onClose }) {
  const [out, setOut] = useState(null);
  const [pending, start] = useTransition();
  return (
    <Modal title={`New code for ${device.label}`} onClose={onClose} width={480}>
      {out?.enrolmentCode ? (
        <CodeBox code={out.enrolmentCode} expiresAt={out.expiresAt} />
      ) : (
        <>
          {out?.error && <Alert type="error">{out.error}</Alert>}
          <p style={{ fontSize: 13, marginTop: 0 }}>The old code stops working.</p>
        </>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <Btn variant="ghost" onClick={onClose}>{out?.enrolmentCode ? "Done" : "Cancel"}</Btn>
        {!out?.enrolmentCode && (
          <Btn disabled={pending} onClick={() => start(async () => setOut(await reissueEnrolmentCode(device.id)))}>Get a new code</Btn>
        )}
      </div>
    </Modal>
  );
}

function SetPin({ people, person, onClose }) {
  const [state, action, pending] = useActionState(setDriverPin, {});
  const options = [{ value: "", label: "Choose a person" }, ...people.map((p) => ({ value: p.id, label: p.isDriver ? `${p.name} (driver)` : p.name }))];
  return (
    <Modal title={person ? `New PIN for ${person.name}` : "Give someone a PIN"} onClose={onClose} width={460}>
      {state?.success ? (
        <>
          <Alert type="success">{state.message}</Alert>
          <div style={{ textAlign: "right" }}><Btn onClick={onClose}>Done</Btn></div>
        </>
      ) : (
        <form action={action} autoComplete="off">
          {state?.error && <Alert type="error">{state.error}</Alert>}
          {person ? <input type="hidden" name="userId" value={person.userId} /> : <Select name="userId" label="Who" options={options} required />}
          <Input name="pin" type="password" label="PIN (4 to 6 digits)" required note="Their current sign-ins end. Tell them the PIN in person." />
          <div style={{ textAlign: "right" }}><Btn type="submit" disabled={pending}>Save the PIN</Btn></div>
        </form>
      )}
    </Modal>
  );
}

export default function PhonesBoard({ devices, pins, people }) {
  const [dialog, setDialog] = useState(null);
  const [message, setMessage] = useState(null);
  const [pending, start] = useTransition();
  const close = () => setDialog(null);
  const live = devices.filter((d) => d.status !== "revoked");

  const deviceRows = devices.map((d) => {
    const [variant, label] = STATUS[d.status] ?? ["default", d.status];
    return [
      <div key="n"><strong>{d.label}</strong><div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{d.kind === "shared" ? "Company phone" : `Personal · ${d.assignedUserName ?? ""}`}</div></div>,
      <Badge key="s" variant={variant}>{label}</Badge>,
      [d.model, d.platform, d.appVersion && `app ${d.appVersion}`].filter(Boolean).join(" · ") || "—",
      when(d.lastSeenAt),
      d.status === "revoked" ? d.revokeReason || "—" : `${d.activeSessions} signed in`,
      <div key="a" style={{ display: "flex", gap: 6 }}>
        {d.status === "pending" && d.kind === "shared" && <Btn size="sm" variant="ghost" onClick={() => setDialog({ type: "code", device: d })}>New code</Btn>}
        {d.status !== "revoked" && <Btn size="sm" variant="ghost" onClick={() => setDialog({ type: "remove", device: d })}>Remove</Btn>}
      </div>,
    ];
  });

  const pinRows = pins.map((p) => [
    <strong key="n">{p.name}</strong>,
    p.lockedUntil && new Date(p.lockedUntil) > new Date() ? <Badge key="l" variant="red">Locked until {when(p.lockedUntil)}</Badge> : p.failedAttempts ? `${p.failedAttempts} wrong tries` : <Badge key="o" variant="green">OK</Badge>,
    `${p.setByName ?? "—"}, ${when(p.updatedAt)}`,
    <div key="a" style={{ display: "flex", gap: 6 }}>
      <Btn size="sm" variant="ghost" onClick={() => setDialog({ type: "pin", person: p })}>New PIN</Btn>
      <Btn size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => setMessage(await clearDriverPin(p.userId)))}>Remove</Btn>
    </div>,
  ]);

  return (
    <>
      {message?.error && <Alert type="error">{message.error}</Alert>}
      {message?.success && <Alert type="success">{message.message}</Alert>}
      <StatGrid>
        <Card><strong style={{ fontSize: 20 }}>{live.filter((d) => d.status === "active").length}</strong><div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>phones in use</div></Card>
        <Card><strong style={{ fontSize: 20 }}>{live.filter((d) => d.status === "pending").length}</strong><div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>waiting to be set up</div></Card>
        <Card><strong style={{ fontSize: 20 }}>{pins.length}</strong><div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>people with a PIN</div></Card>
      </StatGrid>

      <Card style={{ padding: 0, marginBottom: 18 }}>
        <div style={{ padding: "16px 18px 0" }}>
          <SectionHeader
            title="Phones"
            sub="A company phone stays in a truck or with a team, and drivers sign in on it with a PIN. A person's own phone signs in with their QaliSuite email and password."
            action={<Btn onClick={() => setDialog({ type: "register" })}>Register a company phone</Btn>}
          />
        </div>
        <DataTable headers={["Phone", "Status", "Model", "Last seen", "", ""]} rows={deviceRows} empty="No phones yet." />
      </Card>

      <Card style={{ padding: 0 }}>
        <div style={{ padding: "16px 18px 0" }}>
          <SectionHeader
            title="Driver PINs"
            sub="A PIN lets a person sign in on a company phone. Five wrong tries locks it for a while."
            action={<Btn variant="outline" onClick={() => setDialog({ type: "pin" })}>Give someone a PIN</Btn>}
          />
        </div>
        <DataTable headers={["Person", "State", "Set by", ""]} rows={pinRows} empty="Nobody has a PIN yet." />
      </Card>

      {dialog?.type === "register" && <RegisterPhone onClose={close} />}
      {dialog?.type === "remove" && <RemovePhone device={dialog.device} onClose={close} />}
      {dialog?.type === "code" && <NewCode device={dialog.device} onClose={close} />}
      {dialog?.type === "pin" && <SetPin people={people} person={dialog.person} onClose={close} />}
    </>
  );
}
