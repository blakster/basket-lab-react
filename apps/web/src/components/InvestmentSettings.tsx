import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useEffect, useRef, useState } from "react";
import { formatInrGroup, parseInrInput } from "../lib/format";
import { useLab } from "../state/LabContext";
import type { Period, RebalanceFreq } from "../types";

const PERIODS: Period[] = ["3M", "6M", "1Y", "3Y", "5Y", "10Y", "Custom"];
const REBALANCES: { value: RebalanceFreq; label: string }[] = [
  { value: "none", label: "Buy & hold" },
  { value: "annual", label: "Annual" },
  { value: "semi-annual", label: "Semi-annual" },
  { value: "quarterly", label: "Quarterly" },
  { value: "drift-5", label: "±5% drift" },
];

function AmountInput() {
  const { settings, setSettings } = useLab();
  const [draft, setDraft] = useState(() => formatInrGroup(settings.amount));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(formatInrGroup(settings.amount));
  }, [settings.amount]);

  return (
    <label className="field field-amount">
      <span className="sr-only">Amount</span>
      <span className="amount-input">
        <span className="rupee-sign" aria-hidden="true">
          ₹
        </span>
        <Input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          aria-label="Amount"
          value={draft}
          aria-invalid={settings.amount < 100}
          aria-describedby={settings.amount < 100 ? "amount-error" : undefined}
          className="amount-field-input"
          onFocus={(event) => {
            focusedRef.current = true;
            event.currentTarget.select();
          }}
          onChange={(event) => {
            const parsed = parseInrInput(event.target.value);
            if (parsed.status === "invalid") return;
            if (parsed.status === "empty") {
              setDraft("");
              setSettings({ ...settings, amount: 0 });
              return;
            }
            setDraft(parsed.text ?? "");
            setSettings({ ...settings, amount: parsed.value ?? 0 });
          }}
          onBlur={() => {
            focusedRef.current = false;
            const parsed = parseInrInput(draft);
            const next = parsed.status === "ok" ? parsed.value! : settings.amount;
            setSettings({ ...settings, amount: next });
            setDraft(formatInrGroup(next));
          }}
        />
      </span>
      {settings.amount < 100 && (
        <p id="amount-error" className="total-bad">
          Minimum amount should be ₹100
        </p>
      )}
    </label>
  );
}

export function InvestmentSettings() {
  const { settings, setSettings } = useLab();

  return (
    <section className="investment-settings surface-raised" aria-label="Investment settings">
      <h2>Settings</h2>
      <Tabs
        value={settings.mode}
        onValueChange={(value) => {
          if (value === "lumpsum" || value === "sip") {
            setSettings({ ...settings, mode: value });
          }
        }}
      >
        <TabsList
          className="tactile-segmented h-auto rounded-full border-0 p-1"
          aria-label="Investment mode"
        >
          <TabsTrigger
            value="lumpsum"
            className="tactile-segmented-item"
          >
            Lumpsum
          </TabsTrigger>
          <TabsTrigger
            value="sip"
            className="tactile-segmented-item"
          >
            SIP
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <AmountInput />
      <ToggleGroup
        type="single"
        value={settings.period}
        onValueChange={(value) => {
          if (!value) return;
          setSettings({ ...settings, period: value as Period });
        }}
        aria-label="Period"
        className="tactile-segmented period-toggle-group max-md:w-full max-md:justify-between"
      >
        {PERIODS.map((period) => (
          <ToggleGroupItem
            key={period}
            value={period}
            className="tactile-segmented-item max-md:flex-1 max-md:px-1.5 max-md:text-xs"
          >
            {period}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="settings-rebalance">
        <span className="settings-rebalance-label" id="rebalance-label">
          Rebalance
        </span>
        <ToggleGroup
          type="single"
          value={settings.rebalance ?? "none"}
          onValueChange={(value) => {
            if (!value) return;
            const next = value as RebalanceFreq;
            if (next === "none") {
              const { rebalance: _removed, ...rest } = settings;
              setSettings(rest);
            } else {
              setSettings({ ...settings, rebalance: next });
            }
          }}
          aria-labelledby="rebalance-label"
          className="tactile-segmented rebalance-toggle-group"
        >
          {REBALANCES.map((opt) => (
            <ToggleGroupItem
              key={opt.value}
              value={opt.value}
              className="tactile-segmented-item"
            >
              {opt.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {settings.period === "Custom" && (
        <div className="custom-dates">
          <label className="field" htmlFor="custom-date-start">
            <span>Start</span>
            <Input
              id="custom-date-start"
              type="date"
              autoComplete="off"
              value={settings.customStart ?? ""}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  customStart: e.target.value || null,
                })
              }
            />
          </label>
          <label className="field" htmlFor="custom-date-end">
            <span>End</span>
            <Input
              id="custom-date-end"
              type="date"
              autoComplete="off"
              value={settings.customEnd ?? ""}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  customEnd: e.target.value || null,
                })
              }
            />
          </label>
        </div>
      )}
    </section>
  );
}
