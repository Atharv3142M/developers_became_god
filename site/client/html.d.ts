export class Markup {
  constructor(text: string);
  toString(): string;
}
export type Renderable = Markup | string | number | boolean | null | undefined | Renderable[];
export function plain(value: unknown): string;
export function escape(value: unknown): string;
export function html(strings: TemplateStringsArray, ...values: Renderable[]): Markup;
export function githubUrl(value: unknown): string | null;
export function sitePath(base: string, section: string, slug?: string): string;
