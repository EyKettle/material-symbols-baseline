import type { Plugin } from 'vite'
import type { IconName } from './icon-names.js'

export type Variant = 'outlined' | 'rounded' | 'sharp'

export type ScanRuleAnchor =
  | { type: 'jsx'; tag: string }
  | { type: 'css'; selector: string }
  | { type: 'call'; module: string; exportName: string }

export type ScanRuleValue =
  | { type: 'attr'; name: string }
  | { type: 'text' }
  | { type: 'property'; name: string }
  | { type: 'arg'; index: number }

export type ScanVariantSource =
  | { type: 'const'; value: Variant }
  | { type: 'from'; name: string }

export interface ScanRule {
  anchor: ScanRuleAnchor
  value: ScanRuleValue
  variantSource: ScanVariantSource | null
}

export interface IconAttrRule extends ScanRule {
  variant(value: Variant): IconAttrRule
  variantFrom(name: string): IconAttrRule
}

export interface IconTextRule extends ScanRule {
  variant(value: Variant): IconTextRule
  variantFrom(name: string): IconTextRule
}

export interface IconPropertyRule extends ScanRule {
  variant(value: Variant): IconPropertyRule
}

export interface IconArgRule extends ScanRule {
  variant(value: Variant): IconArgRule
}

export interface JsxRuleBuilder {
  attr(name: string): IconAttrRule
  text(): IconTextRule
}

export interface CssRuleBuilder {
  property(name: string): IconPropertyRule
}

export interface CallRuleBuilder {
  arg(index: number): IconArgRule
}

export interface ScanEntry {
  glob: string
  rule: ScanRule
}

export interface ScanBuilder {
  jsx(tag: string): JsxRuleBuilder
  css(selector: string): CssRuleBuilder
  call(module: string, exportName: string): CallRuleBuilder
  files(glob: string, ...rules: ScanRule[]): ScanEntry[]
}

export type MetricsPreset = 'mixed' | 'cjk' | 'latin'

export interface MetricsParameters {
  scale: number
  targetCy: number
}

export interface FontReducerOptions {
  root: string
  logLevel?: 'silent' | 'error' | 'warn' | 'info'
  warnings?: boolean
  defaultVariant?: Variant
  variants?: Variant[]
  scan?: (s: ScanBuilder) => ScanEntry[] | void
  metrics?: MetricsPreset | MetricsParameters
}

export declare function icon(name: IconName): IconName

export default function fontReducer(options: FontReducerOptions): Promise<Plugin[]>

export type { IconName }
