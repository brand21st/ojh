"use client";

import { Suspense, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PageHeader } from "@/components/dashboard/page-header";
import { PrintAgentDevices } from "@/components/dashboard/print-agent-devices";
import { PrintAgentDownloadCard } from "@/components/dashboard/print-agent-download-card";
import { RolesOverview } from "@/components/team/roles-overview";
import { TeamMembersSection } from "@/components/team/team-members-section";
import { PrintingSettings } from "@/components/dashboard/printing-settings";
import { PoliciesSettings } from "@/components/dashboard/policies-settings";
import { IndiaPostParcelDefaultsSettings } from "@/components/dashboard/india-post-parcel-defaults-settings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { IndiaMobileInput } from "@/components/auth/india-whatsapp-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/hooks/use-api";
import { indiaMobileInputDigits } from "@/lib/phone/india-whatsapp";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";
import type { OrganizationSettings } from "@/types/api";

function settingsTabFrom(tabParam: string | null) {
  if (
    tabParam === "printing" ||
    tabParam === "shipping" ||
    tabParam === "policies" ||
    tabParam === "members" ||
    tabParam === "roles"
  ) {
    return tabParam;
  }
  return "organization";
}

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsContent />
    </Suspense>
  );
}

function SettingsContent() {
  // Follows ?tab= on every navigation (in-app links such as Sidekick's "Open Printing settings"), not just the first load.
  const paramTab = settingsTabFrom(useSearchParams().get("tab"));
  const [tab, setTab] = useState(paramTab);
  const [shownParam, setShownParam] = useState(paramTab);
  if (paramTab !== shownParam) {
    setShownParam(paramTab);
    setTab(paramTab);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Organization, team and roles, security, notifications, printing, shipping, and policies."
      />
      <Tabs value={tab} onValueChange={setTab} className="space-y-6">
        <TabsList className="flex h-auto w-full flex-wrap justify-start">
          <TabsTrigger value="organization">Organization</TabsTrigger>
          <TabsTrigger value="members">Team</TabsTrigger>
          <TabsTrigger value="roles">Roles</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
          <TabsTrigger value="printing">Printing</TabsTrigger>
          <TabsTrigger value="shipping">Shipping</TabsTrigger>
          <TabsTrigger value="policies">Policies</TabsTrigger>
        </TabsList>
        <TabsContent value="organization">
          <OrganizationSection />
        </TabsContent>
        <TabsContent value="members">
          <TeamMembersSection />
        </TabsContent>
        <TabsContent value="roles">
          <RolesOverview />
        </TabsContent>
        <TabsContent value="security">
          <SecuritySection />
        </TabsContent>
        <TabsContent value="notifications">
          <NotificationsSection />
        </TabsContent>
        <TabsContent
          value="printing"
          className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(22rem,0.8fr)]"
        >
          <PrintAgentDownloadCard />
          <PrintAgentDevices />
          <PrintingSettings />
        </TabsContent>
        <TabsContent value="shipping">
          <IndiaPostParcelDefaultsSettings />
        </TabsContent>
        <TabsContent value="policies">
          <PoliciesSettings />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function OrganizationSection() {
  const queryClient = useQueryClient();
  const me = useMe();
  const canManage = meCan(me.data, "org.manage");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [pincode, setPincode] = useState("");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const query = useQuery({
    queryKey: ["organization-settings"],
    queryFn: () => api<OrganizationSettings>("/api/v1/organizations"),
  });

  const settingsStamp = `${query.dataUpdatedAt}:${me.data?.organization?.name ?? ""}`;
  const [appliedSettings, setAppliedSettings] = useState("");
  if (query.data && settingsStamp !== appliedSettings) {
    setAppliedSettings(settingsStamp);
    setName(query.data.name ?? me.data?.organization?.name ?? "");
    setPhone(indiaMobileInputDigits(query.data.phone ?? ""));
    setLine1(query.data.line1 ?? "");
    setLine2(query.data.line2 ?? "");
    setCity(query.data.city ?? "");
    setState(query.data.state ?? "");
    setPincode(query.data.pincode ?? "");
    if (!logoFile && !removeLogo) {
      setLogoPreview(query.data.logoUrl ?? query.data.logo_url ?? null);
    }
  }

  const mutation = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.append("name", name || query.data?.name || me.data?.organization?.name || "");
      body.append("phone", phone);
      body.append("line1", line1);
      body.append("line2", line2);
      body.append("city", city);
      body.append("state", state);
      body.append("pincode", pincode);
      if (logoFile) body.append("logo", logoFile);
      else if (removeLogo) body.append("removeLogo", "true");
      return api<OrganizationSettings>("/api/v1/organizations", {
        method: "PATCH",
        body,
      });
    },
    onSuccess: (data) => {
      toast.success("Organization updated. New labels will use this identity.");
      setLogoFile(null);
      setRemoveLogo(false);
      if (logoInputRef.current) logoInputRef.current.value = "";
      setLogoPreview(data.logoUrl ?? data.logo_url ?? null);
      queryClient.invalidateQueries({ queryKey: ["me"] });
      queryClient.invalidateQueries({ queryKey: ["organization-settings"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Organization</CardTitle>
        <CardDescription>
          Name, address, phone, and logo printed as the sender on India Post shipping labels.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid max-w-xl grid-cols-[minmax(0,1fr)] gap-4">
        <Field label="Name">
          <Input disabled={!canManage} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Phone number">
          <IndiaMobileInput
            id="organization-phone"
            disabled={!canManage}
            placeholder="10-digit mobile number"
            value={phone}
            onChange={setPhone}
          />
          <p className="mt-1 text-xs text-muted">
            India Post sender_mobile_no. 10 digits starting with 6, 7, 8 or 9. This is not the customer phone.
          </p>
        </Field>
        <Field label="Address line 1">
          <Input disabled={!canManage} value={line1} onChange={(event) => setLine1(event.target.value)} />
        </Field>
        <Field label="Address line 2">
          <Input disabled={!canManage} value={line2} onChange={(event) => setLine2(event.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City">
            <Input disabled={!canManage} value={city} onChange={(event) => setCity(event.target.value)} />
          </Field>
          <Field label="State">
            <Input disabled={!canManage} value={state} onChange={(event) => setState(event.target.value)} />
          </Field>
        </div>
        <Field label="Pincode">
          <Input
            disabled={!canManage}
            inputMode="numeric"
            maxLength={6}
            placeholder="682311"
            value={pincode}
            onChange={(event) => setPincode(event.target.value)}
          />
        </Field>
        <Field label="Logo">
          {logoPreview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoPreview} alt="Organization logo" className="h-16 w-16 rounded-lg border border-border object-contain" />
          ) : (
            <p className="text-sm text-muted">No logo uploaded.</p>
          )}
          <input
            ref={logoInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            disabled={!canManage}
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              if (logoPreview?.startsWith("blob:")) URL.revokeObjectURL(logoPreview);
              setLogoFile(file);
              setRemoveLogo(false);
              setLogoPreview(file ? URL.createObjectURL(file) : query.data?.logoUrl ?? query.data?.logo_url ?? null);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canManage}
              onClick={() => logoInputRef.current?.click()}
            >
              {logoPreview ? "Change" : "Upload"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-error"
              disabled={!canManage || (!logoPreview && !logoFile)}
              onClick={() => {
                if (logoPreview?.startsWith("blob:")) URL.revokeObjectURL(logoPreview);
                setLogoFile(null);
                setRemoveLogo(true);
                setLogoPreview(null);
                if (logoInputRef.current) logoInputRef.current.value = "";
              }}
            >
              Delete
            </Button>
          </div>
          {removeLogo ? (
            <p className="text-xs text-muted">Logo will be removed when you save.</p>
          ) : null}
        </Field>
        <Button type="button" onClick={() => mutation.mutate()} disabled={!canManage || mutation.isPending}>
          Save organization
        </Button>
      </CardContent>
    </Card>
  );
}

function SecuritySection() {
  const [password, setPassword] = useState("");

  const mutation = useMutation({
    mutationFn: async () => {
      const { createClient } = await import("@/lib/supabase/client");
      const supabase = createClient();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Password updated.");
      setPassword("");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Security</CardTitle>
        <CardDescription>Session is cookie-based. Update your password here.</CardDescription>
      </CardHeader>
      <CardContent className="grid max-w-md gap-4">
        <Field label="New password">
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Button
          type="button"
          disabled={password.length < 8 || mutation.isPending}
          onClick={() => mutation.mutate()}
        >
          Update password
        </Button>
      </CardContent>
    </Card>
  );
}

function NotificationsSection() {
  const queryClient = useQueryClient();
  const [emailAlerts, setEmailAlerts] = useState<boolean | null>(null);
  const [inApp, setInApp] = useState<boolean | null>(null);

  const query = useQuery({
    queryKey: ["notification-settings"],
    queryFn: () =>
      api<{ emailAlerts?: boolean; inApp?: boolean }>("/api/v1/settings/notifications"),
  });
  const emailValue = emailAlerts ?? query.data?.emailAlerts ?? true;
  const inAppValue = inApp ?? query.data?.inApp ?? true;

  const mutation = useMutation({
    mutationFn: () =>
      api("/api/v1/settings/notifications", {
        method: "PATCH",
        body: JSON.stringify({ emailAlerts: emailValue, inApp: inAppValue }),
      }),
    onSuccess: () => {
      toast.success("Notification preferences saved.");
      queryClient.invalidateQueries({ queryKey: ["notification-settings"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
        <CardDescription>Choose how this workspace alerts you about booking and job failures.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-3 text-sm">
          <Checkbox
            checked={emailValue}
            onCheckedChange={(value) => setEmailAlerts(value === true)}
          />
          Email alerts
        </label>
        <label className="flex items-center gap-3 text-sm">
          <Checkbox
            checked={inAppValue}
            onCheckedChange={(value) => setInApp(value === true)}
          />
          In-app notifications
        </label>
        <Button type="button" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
          Save preferences
        </Button>
      </CardContent>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
