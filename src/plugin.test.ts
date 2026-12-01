import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Field } from '@kiosko/sdk';
import { VERSION } from './http.ts';
import plugin from './index.ts';

const json = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));

test('one version everywhere: package.json, the manifest, the plugin and its User-Agent', () => {
  const pkg = json('package.json');
  const manifest = json('kiosko-manifest.json');
  assert.equal(plugin.version, pkg.version);
  assert.equal(manifest.version, pkg.version);
  assert.equal(VERSION, pkg.version);
});

test('every source has profiles; its tokens and passwords are secret; its address is a network risk', () => {
  for (const s of plugin.sources ?? []) {
    assert.equal(s.profiles, true, s.id);
    const props = (s.options as { props: Record<string, Field & { secret?: boolean; risk?: unknown }> }).props;
    assert.equal(props.token?.secret, true, s.id);
    assert.equal(props.password?.secret, true, s.id);
    assert.equal(props.url?.risk, 'network', s.id);
    for (const [k, f] of Object.entries(props)) if (f.kind === 'string' && f.secret) assert.equal(f.default, '', `${s.id}.${k}`);
  }
});

test("it only talks to the hosts the user types: no programs, no files, Kiosko's network fence", () => {
  assert.deepEqual(plugin.permissions, { network: ['user'] });
  assert.deepEqual(plugin.languages, ['en', 'es', 'de', 'zh-Hant', 'zh-Hans']);
});

test('demo data names no real host: every domain in it is an example one', () => {
  const text = JSON.stringify([...(plugin.widgets ?? []).map((w) => w.demo?.({ options: {} as never, now: 0, locale: 'en' })), ...(plugin.sources ?? []).map((s) => s.demo?.({ now: 0, locale: 'en' }))]);
  const domains = [...text.matchAll(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi)].map((m) => m[0]);
  assert.ok(domains.length > 0);
  assert.deepEqual(domains.filter((d) => !/(^|\.)example(\.(com|net|org))?$/.test(d)), []);
});
