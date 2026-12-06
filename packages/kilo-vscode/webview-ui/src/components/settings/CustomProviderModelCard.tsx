import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { Checkbox } from "@kilocode/kilo-ui/checkbox"
import { Button } from "@kilocode/kilo-ui/button"
import { For, Show, type ParentProps } from "solid-js"
import type { CustomProviderPackage } from "../../../../src/shared/provider-model"
import { efforts, PRESETS } from "./custom-provider-efforts"
import { useLanguage } from "../../context/language"

export type Translator = ReturnType<typeof useLanguage>["t"]

// undefined = not set; true/false = enable_thinking value
export type EnableThinkingValue = undefined | boolean
export type ThinkingTypeValue = undefined | "enabled" | "disabled" | "adaptive"
export type SplitReasoningValue = undefined | boolean
export type ReasoningEffortValue = undefined | "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
export type OutputEffortValue = undefined | "low" | "medium" | "high" | "xhigh" | "max"
export type ChatTemplateArgsValue = undefined | boolean
export type Modality = "text" | "audio" | "image" | "video" | "pdf"

export type Modalities = {
  input?: Modality[]
  output?: Modality[]
}

export type VariantEntry = {
  name: string
  raw?: Record<string, unknown>
  enableThinking: EnableThinkingValue
  thinking: ThinkingTypeValue
  splitReasoning: SplitReasoningValue
  reasoningEffort: ReasoningEffortValue
  outputEffort: OutputEffortValue
  chatTemplateArgs: ChatTemplateArgsValue
}

export type ModelEntry = {
  id: string
  name: string
  reasoning: boolean
  supportsImages: boolean
  modalities: Modalities
  variants: VariantEntry[]
  explicit?: boolean
  preset?: boolean
}

type ModelRowProps = {
  m: ModelEntry
  errors: { id?: string; name?: string; variants?: Array<{ name?: string }> }
  t: Translator
  canRemove: boolean
  npm: CustomProviderPackage
  onEffort: (name: (typeof PRESETS)[number], checked: boolean) => void
  onApply: () => void
  onChangeId: (val: string) => void
  onChangeName: (val: string) => void
  onChangeReasoning: (val: boolean) => void
  onChangeSupportsImages: (val: boolean) => void
  onRemove: () => void
  onTest: (image: boolean) => void
  canTest: boolean
}

export function ModelTable(props: ParentProps<{ kind: "selected" | "fetched"; label: string; t: Translator }>) {
  return (
    <div class="custom-provider-table-scroll" tabIndex={0} role="region" aria-label={props.label}>
      <table class="custom-provider-model-table" data-kind={props.kind} aria-label={props.label}>
        <colgroup>
          <col />
          <col />
          <col />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">{props.t("provider.custom.models.id.label")}</th>
            <th scope="col">{props.t("provider.custom.models.name.label")}</th>
            <th scope="col">{props.t("provider.custom.models.effort")}</th>
            <th scope="col">{props.t("provider.custom.models.modalities.image")}</th>
            <th scope="col">{props.t("provider.custom.models.action")}</th>
          </tr>
        </thead>
        <tbody>{props.children}</tbody>
      </table>
    </div>
  )
}

export function ProbeActions(props: { t: Translator; disabled?: boolean; onTest: (image: boolean) => void }) {
  return (
    <>
      <Button
        type="button"
        size="small"
        variant="secondary"
        disabled={props.disabled}
        onClick={() => props.onTest(false)}
      >
        {props.t("provider.custom.models.test")}
      </Button>
      <Button
        type="button"
        size="small"
        variant="secondary"
        disabled={props.disabled}
        onClick={() => props.onTest(true)}
      >
        {props.t("provider.custom.models.testImage")}
      </Button>
    </>
  )
}

export function ModelRow(props: ModelRowProps) {
  const issue = () => props.errors.variants?.find((error) => error.name)?.name

  return (
    <tr>
      <td>
        <TextField
          label={props.t("provider.custom.models.id.label")}
          hideLabel
          placeholder={props.t("provider.custom.models.id.placeholder")}
          title={props.m.id}
          value={props.m.id}
          onChange={props.onChangeId}
          validationState={props.errors.id ? "invalid" : undefined}
          error={props.errors.id}
        />
      </td>
      <td>
        <TextField
          label={props.t("provider.custom.models.name.label")}
          hideLabel
          placeholder={props.t("provider.custom.models.name.placeholder")}
          title={props.m.name}
          value={props.m.name}
          onChange={props.onChangeName}
          validationState={props.errors.name ? "invalid" : undefined}
          error={props.errors.name}
        />
      </td>
      <td>
        <Checkbox checked={props.m.reasoning} onChange={props.onChangeReasoning}>
          {props.t("provider.custom.models.reasoning.label")}
        </Checkbox>

        <Show when={props.npm !== "@ai-sdk/anthropic"}>
          <div class="custom-provider-efforts">
            <Show when={props.m.reasoning && !props.m.explicit && !props.m.variants.length && !props.m.preset}>
              <Button type="button" size="small" variant="secondary" onClick={props.onApply}>
                {props.t("provider.custom.models.efforts.apply")}
              </Button>
            </Show>
            <div class="custom-provider-efforts-options">
              <For each={PRESETS}>
                {(name) => (
                  <Checkbox
                    checked={efforts(props.m, props.npm).some((v) => v.name === name && v.raw?.disabled !== true)}
                    disabled={!props.m.reasoning}
                    onChange={(checked) => props.onEffort(name, checked)}
                  >
                    {props.t(name === "xhigh" ? "prompt.thinking.extraHigh" : `prompt.thinking.${name}`)}
                  </Checkbox>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={issue()}>
          {(error) => (
            <span role="alert" class="custom-provider-error">
              {error()}
            </span>
          )}
        </Show>
      </td>
      <td>
        <Checkbox hideLabel checked={props.m.supportsImages} onChange={props.onChangeSupportsImages}>
          {props.t("provider.custom.models.modalities.image")}
        </Checkbox>
      </td>
      <td>
        <div class="custom-provider-model-actions">
          <ProbeActions t={props.t} disabled={!props.canTest} onTest={props.onTest} />
          <IconButton
            type="button"
            icon="trash"
            variant="ghost"
            onClick={props.onRemove}
            disabled={!props.canRemove}
            aria-label={props.t("provider.custom.models.remove")}
          />
        </div>
      </td>
    </tr>
  )
}
