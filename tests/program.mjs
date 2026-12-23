import { resolve } from 'node:path'
import test from 'node:test'
import { buildReference } from './upstream.mjs'
import { compareProgram } from './program-compare.mjs'

const reference = buildReference('checker')
const cli = resolve('tsb')
const compare = (files, roots) => compareProgram(reference, cli, files, roots)

test('a function in a later source can use a merged script interface', () => {
  const files = {
    'use.ts': 'interface Profile { age: number } const p: Profile = { name: "Ada", age }; const msg = show(p); const bad: boolean = msg;',
    'model.ts': 'interface Profile { name: string } const age = 3; function show(x: Profile) { return x.name; }',
  }
  compare(files)
  compare(files, ['model.ts', 'use.ts'])
})

test('identical offsets and names stay separate in modules', () => compare({
  'one.ts': 'export const a = 1; function use() { return a; } const b = use();',
  'two.ts': 'export const a = "x"; function use() { return a; } const b = use();',
  'three.ts': 'export const a = true; const b: number = a;',
}))

test('same-named files in different directories report errors on their own spans', () => compare({
  'a/main.ts': 'export const x: string = 7;',
  'b/main.ts': 'export const x: number = "hello";',
}))

test('a script global is visible in a module, module private names stay private', () => compare({
  'use.ts': 'export const name = shared; const missing = secret;',
  'global.ts': 'const shared = 42;',
  'other.ts': 'export const hidden = 0; const secret = 1;',
}))

test('duplicate block-scoped globals report diagnostics on both declarations', () => compare({
  'first.ts': 'const collision = 10;',
  'second.ts': 'const collision = 11;',
}))

test('mutually recursive file declarations have stable type identities', () => compare({
  'a.ts': 'interface Left { b: Right } declare const left: Left; const r = left.b;',
  'b.ts': 'interface Right { a: Left } declare const right: Right; const l = right.a;',
}))

test('the entry pulls in relative dependencies and follows .js substitutions', () => compare({
  'app.ts': "import { read, data, type Box } from './lib/index.js'; const b: Box<number> = data; export const out = read(b); const bad: string = out;",
  'lib/index.ts': "export { value as data, read } from '../model'; export type { Box } from '../model';",
  'model.ts': "export interface Box<T> { value: T } export const value: Box<number> = {value: 42}; export function read<T>(box: Box<T>): T { return box.value; }",
}, ['app.ts']))

test('directory indexes, namespace access and default exports', () => compare({
  'entry.ts': "import f, * as lib from './lib'; const a: lib.Box = {x: 3}; const b = f(a); const c = lib.x;",
  'lib/index.ts': "export interface Box { x: number } export default function read(a: Box): number {return a.x;} export const x = 3;",
}, ['entry.ts']))

test('namespace re-exports and star barrels resolve back to their source', () => compare({
  'a.ts': "export const n = 10; export default 0;",
  'b.ts': "export * from './a'; export * as sub from './a';",
  'c.ts': "import {n as value, sub} from './b'; let v = sub.n; const w = value;",
}, ['c.ts']))

test('cycles retain type-only references in both directions', () => compare({
  'a.ts': "import type { B } from './b'; export interface A { b: B } export function getB(x: A): B { return x.b; }",
  'b.ts': "import type { A } from './a'; export interface B { a: A } export function getA(x: B): A { return x.a; }",
}, ['a.ts']))

test('missing import and invalid writes are diagnosed at their use sites', () => compare({
  'a.ts': "export let n = 5; export class C { v = 1; }",
  'b.ts': "import {n, missing} from './a'; import type {C} from './a'; import {absent} from './lost'; n = 2; const c = new C();",
}, ['b.ts']))

test('a default expression and a declared dependency keep their own source positions', () => compare({
  'entry.ts': "import answer from './answer'; import {twice} from './api'; const value = twice(answer);",
  'answer.ts': 'export default 42;',
  'api.d.ts': 'export declare function twice(n: number): number;',
}, ['entry.ts']))

test('missing side effects, script imports and explicit source extensions', () => compare({
  'entry.ts': "import './missing'; import {v} from './dep.ts'; import {x} from './script'; export {missing} from './dep';",
  'dep.ts': 'export const v = 3; export default 1;',
  'script.ts': 'const x = 4;',
}, ['entry.ts']))

test('a cycle of aliases without a definition reports the circular names', () => compare({
  'a.ts': "export {v} from './b';",
  'b.ts': "export {v} from './a';",
}, ['a.ts']))

test('barrel conflicts are reported unless an explicit export wins', () => compare({
  'left.ts': 'export const n = 1;',
  'right.ts': 'export const n = 2;',
  'conflict.ts': "export * from './left'; export * from './right';",
  'explicit.ts': "export * from './left'; export * from './right'; export {n} from './right';",
  'entry.ts': "import {n} from './explicit'; import './conflict'; const r = n;",
}, ['entry.ts']))

test('a diamond can expose the same declaration through several star exports', () => compare({
  'shared.ts': 'export const shared = 42;',
  'left.ts': "export {shared} from './shared';",
  'right.ts': "export * from './shared';",
  'both.ts': "export * from './left'; export * from './right';",
  'entry.ts': "import {shared} from './both'; const answer = shared;",
}, ['entry.ts']))

test('a type-only import cannot construct a class', () => compare({
  'model.ts': 'export class Model { value = 3; }',
  'entry.ts': "import {type Model} from './model'; const m: Model = new Model();",
}, ['entry.ts']))

test('global augmentation exports join the script scope without exposing private names', () => compare({
  'extra.ts': 'export {}; declare global { interface Config { version: string } const cfg: Config; } const secret = 1;',
  'main.ts': "import './extra'; interface Local extends globalThis.Config { size: number } const label = cfg.version; const absent = secret;",
}, ['main.ts']))

test('a late generic base augmentation retains each inherited type argument', () => compare({
  'a.ts': 'interface Base<T> { x: T } interface Child<T> extends Base<T> {}',
  'b.ts': 'interface Base<T> { extra: T } declare const a: Child<string>; const s = a.extra;',
}))

test('a scoped dependency selects types from an exported subpath', () => compare({
  'src/main.ts': "import {format} from '@scope/codec/text'; const s = format(123); const n: number = s;",
  'node_modules/@scope/codec/package.json': JSON.stringify({
    name: '@scope/codec', exports: { './*': { types: './types/*.d.ts', import: './js/*.js' } }
  }),
  'node_modules/@scope/codec/types/text.d.ts': 'export declare function format(x: number): string;',
  'node_modules/@scope/codec/js/text.js': 'export const format = String;'
}, ['src/main.ts']))

test('package types and @types fallback are discovered through parent directories', () => compare({
  'src/main.ts': "import {p} from 'widget'; import {n} from 'legacy'; export const total = p + n;",
  'node_modules/widget/package.json': '{"types":"dist/types.d.ts","main":"dist/app.js"}',
  'node_modules/widget/dist/types.d.ts': 'export declare const p: number;',
  'node_modules/@types/legacy/index.d.ts': 'export declare const n: number;'
}, ['src/main.ts']))

test('exports hide internal files even when they exist on disk', () => compare({
  'entry.ts': "import {secret} from 'widget/private'; const s = secret;",
  'node_modules/widget/package.json': '{"exports":{".":"./index.js"}}',
  'node_modules/widget/private.d.ts': 'export declare const secret: string;'
}, ['entry.ts']))

test('package imports and self-references honor exact entries ahead of wildcard paths', () => compare({
  'src/main.ts': "import {s} from '#alias'; import {n} from 'app/foo'; const t = s + n;",
  'package.json': JSON.stringify({name: 'app', imports: {'#alias':'./src/a.ts'},
    exports:{'./*':'./types/*.js', './foo': {types:'./types/special.d.ts'}}}),
  'src/a.ts': 'export const s = 123;',
  'types/foo.d.ts': 'export declare const n: string;',
  'types/special.d.ts': 'export declare const n: number;'
}, ['src/main.ts']))

test('path references bring global declarations into the program', () => compare({
  'src/app.ts': '/// <reference path="../types/api.d.ts" />\nconst answer = twice(21); const bad = twice("bad");',
  'types/api.d.ts': 'declare function twice(n: number): number;'
}, ['src/app.ts']))

test('a missing path reference reports the quoted file location', () => compare({
  'src/app.ts': '/// <reference path="../types/missing.d.ts" />\nconst value = 0;'
}, ['src/app.ts']))

test('an internal alias follows a nested namespace in another declaration file', () => compare({
  'api.d.ts': 'declare namespace Outer { export namespace Inner { export const n: number; } }',
  'app.ts': 'import Tools = Outer.Inner; const v = Tools.n; const bad: string = v;'
}, ['api.d.ts', 'app.ts']))

test('reopened ambient namespaces merge types and resolve unqualified siblings', () => compare({
  'base.d.ts':'declare namespace App { interface Result { name: string } type Key = number; }',
  'api.d.ts':'declare namespace App { interface Result { id: Key } function read(id: Key): Result; }',
  'main.ts':'const a = App.read(1).id; const b = App.read(1).name; const bad: number = b;'
}))

test('inherited accessor reads and writes use different types', () => compare({
  'lib.d.ts': 'interface Base { get value(): number; set value(x: string | number); } interface Child extends Base {} declare const child: Child;',
  'main.ts': 'child.value = "4"; const n = child.value; child.value = true;'
}))

test('quoted names survive an intermediate re-export', () => compare({
  'source.ts':'const a = 42; export {a as "odd key"};',
  'relay.ts':'export {"odd key" as "new key"} from "./source.js";',
  'use.ts':'import {"new key" as answer} from "./relay.js"; const n = answer; const bad: string = n;'
}, ['use.ts']))

test('one package can supply both import and require declarations', () => compare({
  'use.ts':[
    'import type {T as Str} from "pkg" with {"resolution-mode": "import"};',
    'type Num = import("pkg", {with: {"resolution-mode": "require"}}).T;',
    'declare const s: Str; declare const n: Num;',
    'const a = s.value; const b = n.value; const bad: string = n.value;'
  ].join('\n'),
  'node_modules/pkg/package.json': JSON.stringify({exports:{'.':{import:'./esm.mjs',require:'./cjs.cjs'}}}),
  'node_modules/pkg/esm.d.mts':'export interface T {value:string}',
  'node_modules/pkg/cjs.d.cts':'export interface T {value:number}'
}, ['use.ts']))

test('resolution mode and import attribute diagnostics preserve spans', () => compare({
  'use.ts':[
    'import {x} from "./source.js" with {"resolution-mode": "import"};',
    'export type {T} from "./source.js" with {"resolution-mode": "invalid"};',
    'type Bad = import("./source.js", {with: {"resolution-mode": "bad"}}).T;',
    'const kind = "x"; import "./source.js" with {type: kind};'
  ].join('\n'),
  'source.ts':'export const x = 1; export type T = number;'
}, ['use.ts']))

test('class bodies can read preceding values and hoisted signatures in distinct modules', () => compare({
  'a.ts': 'export class A { value: number = make(1); read(): number { return make(this.value); } } function make(n: number): number { return n; }',
  'b.ts': 'export class B { value: string = make(1); read(): string { return make(this.value); } } function make(n: string): string { return n; }',
  'use.ts': 'import {A} from "./a"; import {B} from "./b"; const a = new A().read(); const b = new B().read();'
}))

test('strict and loose null checks preserve residual alias names and types', () => compare({
  'types.ts':'export type Maybe = string | null;',
  'use.ts':`import type {Maybe} from "./types";
    function f(x?: Maybe, u?: unknown) {
      if (x == undefined) { const a = x; } else { const b = x; }
      if (x === null) { const c = x; } else { const d = x; }
      if (undefined !== x) { const e = x; } else { const f = x; }
      if (null != x) { const g = x; } else { const h = x; }
      if (u == null) { const i = u; } else { const j = u; }
    }`
}))

test('catch annotations and aliased typeof guards match tsgo through writes', () => compare({
  'guards.ts':`
    try {} catch (value) {
      const ok = typeof value === "string";
      if (ok) { const s = value; }
      value = 0;
      if (ok) { value.toUpperCase(); }
    }
    try {} catch (error: any) { const a = error; }
    try {} catch (error: unknown) { const u = error; }
    try {} catch (error: string) { const bad = error; }
    try {} catch (error = 3) {}
  `
}))

test('accessor overrides and abstract class diagnostics survive imports', () => compare({
  'base.ts': `export abstract class Base {
      abstract run(): number;
      get size(): number { return 42; }
      label = "base";
    }`,
  'app.ts': `import {Base} from "./base.js";
    class Missing extends Base {}
    class Sub extends Base {
      constructor(public size: number) { super(); }
      run() { return 1; }
      get label() { return "sub"; }
    }
    const bad = new Base();
    const value = new Sub(2).run();`
}))

test('private identifiers and static fields retain the declaring class across files', () => compare({
  'base.ts':`export class Base {
      #x = 1;
      protected static nameLength = 5;
      static read(b: Base): number { return b.#x; }
    }`,
  'child.ts':`import {Base} from "./base";
    class Child extends Base {
      static lengthOfName(): number { return this.nameLength; }
    }
    const size = Child.lengthOfName();
    const bad = new Child().#x;`
}))

test('static blocks see imports, earlier bindings and later method declarations', () => compare({
  'dep.ts':'export const initial: number = 42;',
  'app.ts':`import {initial} from "./dep";
    let result: number;
    class Store {
      static { result = Store.normalize(initial); }
      static normalize(n: number): number { return n; }
    }
    const observed = result;`
}))

test('private declarations, brand tests and method writes report precise spans', () => compare({
  'api.ts':`export class Box {
      #n = 1;
      #reset() {}
      read(value: object) {
        if (#n in value) { const n = value.#n; }
        this.#reset = () => {};
        delete this.#n;
      }
    }`,
  'app.ts':`import {Box} from "./api";
    const box = new Box();
    const bad = box.#n;
    const invalid = { #key: 3 };`
}))

test('typeof narrowing preserves literals, excludes impossible branches and keeps null with object', () => compare({
  'guard.ts': `function f<T>(x: unknown, mixed: "foo" | "bar" | 42, generic: T, obj: object | null) {
        const kind = typeof x;
        if (typeof x === "object") { const yes = x; } else { const no = x; }
        if (typeof mixed === "string") { const words = mixed; } else { const num = mixed; }
        if ("object" === typeof generic) { const narrowed = generic; }
        if (typeof obj === "object") { obj.toString(); } else { obj.toString(); }
    }`
}))

test('after a nullable access the result still has its declared type', () => compare({
  'model.ts':'export interface Row { label: string }',
  'use.ts':`import type { Row } from "./model";
    declare const value: Row | null | undefined;
    const a = value.label;
    const b = value?.label;
    const c = value.missing;
    declare function get(): Row | undefined;
    const d = get().label;`
}))

test('tail-recursive functions keep only concrete return candidates', () => compare({
  'f.ts':`function again() { return again(); }
    function count(n: number) { if (n) return count(n - 1); return 42; }
    function empty(n: number) { if (n) return []; return []; }
    const a = again(); const b = count(2); const c = empty(0);`
}))

test('globalThis uses script variables and functions across files without exposing lexical bindings', () => compare({
  'globals.ts':'var total = 2; const privateCount = 3; function getTotal(): number { return total; }',
  'app.ts':'const a = globalThis.total; const b = globalThis.getTotal(); const c = globalThis.privateCount;'
}))

test('constructor arguments and super property reads use the base module', () => compare({
  'base.ts':`export class Base {
        constructor(n: number) {}
        field = 1;
        get title(): string { return "ok"; }
        run(): number { return 1; }
    }`,
  'app.ts':`import {Base} from "./base";
    class Child extends Base {
        constructor() { this.run(); super("bad"); }
        check() { const s = super.title; const n = super.run(); super.field; }
    }`
}))

test('conditional super calls account for paths that skip evaluation', () => compare({
  'flow.ts':`class Base { method(){return 42;} }
    class X extends Base { constructor(b:boolean){ b ? super():this.method(); this.method(); } }
    class Y extends Base { constructor(b:boolean){ b && super(); this.method(); } }
    class Z extends Base { constructor(b:boolean){ while(b) {super(); break;} this.method(); } }
    class W extends Base { constructor(b:boolean){ if(b) super(); else super(); this.method(); } }`
}))

test('forwarding an optional argument selects the correct overload and preserves null errors', () => compare({
  'api.ts':`export class Base { run(options?: { stream?: boolean }): void {} }
    export function read(x?: string): string;
    export function read(x: number): number;
    export function read(x?: string | number) { return x; }
    export function numeric<T extends number>(x?: T): T { return x!; }`,
  'app.ts':`import {Base,read,numeric} from './api';
    class Child extends Base {
      run(options?: { stream?: boolean }) { super.run(options); }
    }
    declare const label: string | undefined;
    declare const input: number | undefined;
    declare const missing: number | null;
    const s = read(label);
    const n = numeric(input);
    const bad = numeric(missing);`
}))

test('a subclass without a constructor forwards constraints and visibility from the base', () => compare({
  'model.ts':`export class Box<T> { constructor(public value: T) {} }
    export class Secret { private constructor(label: string) {} }
    export class Protected { protected constructor(id: number) {} }`,
  'app.ts':`import {Box,Secret,Protected} from "./model";
    class TextBox extends Box<string> {}
    class Invalid extends Secret {}
    class Hidden extends Protected {}
    const good = new TextBox("ok");
    const bad = new TextBox(2);
    const hidden = new Hidden(1);`
}))

test('predicate calls narrow the selected argument, type argument and method receiver', () => compare({
  'guards.ts':`export declare function check<T>(label: string, v: unknown): v is T;
    export function word(label: string, value: string | number) { return typeof value === "string"; }
    export interface Item { valid(): this is Ready }
    export interface Ready extends Item { value: number }`,
  'use.ts':`import {check,word,type Item} from "./guards";
    declare const a: unknown, b: number | string, row: Item;
    if (check<string>("string",a)) { const str = a; }
    if (word("input",b)) { const yes = b; } else { const no = b; }
    if (row.valid()) { const value = row.value; }
    const f = word;`
}))

test('invalid predicate targets report the relevant parameter or type span', () => compare({
  'bad.ts':`function bogus(x: string): x is number { return true; }
    declare function wrong(x: string): y is number;
    declare function bad(...rest: unknown[]): rest is string[];
    declare function pattern({a}: {a:unknown}): a is number;`
}))

test('dotted namespaces reopen an existing export and check each nested body', () => compare({
  'api.ts': `export namespace App.Data { export const offset = 3; }
    export namespace App.Data.Inner {
      export interface Row { value: number }
      export const row: Row = { value: offset + 1 };
      const bad: string = row.value;
    }`,
  'use.ts': `import { App } from './api';
    const entry: App.Data.Inner.Row = App.Data.Inner.row;
    const wrong: string = entry.value;`,
}, ['use.ts']))

test('inferred class methods read primitive values in the enclosing namespace', () => compare({
  'state.ts': `namespace State {
    export let count = 1;
    export class Box { read() { return count; } }
    export const result = new Box().read();
  }
  const bad: string = State.result;`,
}))

test('namespace variable writes distinguish const declarations and imported module objects', () => compare({
  'state.ts': `export let count = 1;
    export namespace State {
      export let count = 1;
      export const code = 42;
      export const { flag } = { flag: true };
    }`,
  'use.ts': `import * as lib from './state';
    lib.count = 2;
    lib.State.count = 2;
    lib.State.code = 1;
    lib.State.flag = false;`,
}, ['use.ts']))

test('an ambient export marker hides helper types without changing later reopenings', () => compare({
  'api.d.ts': `export declare namespace API {
    interface Hidden { value: number }
    export function run(data: Hidden): number;
    export {};
  }
  export declare namespace API { interface Visible { value: number } }`,
  'use.ts': `import {API} from './api';
    const ok: API.Visible = {value: 1};
    const result = API.run(ok);
    const hidden: API.Hidden = ok;`,
}, ['use.ts']))

test('computed numeric members retain distinct identities and support reverse indexing', () => compare({
  'flag.ts': `enum C { A = get(), B = get(), W = A | B, Txt = 's' }
    function get() { return 2 }
    const x = C[C.A];
    const y = C[1];
    const z = C.W;
    let code: C = 10;
    const a: C.A = C.B;
    const b: C.B = 5;
    const c: C.A = C.A;`
}))

test('invalid computed members report initializer and reference spans', () => compare({
  'invalid.ts': `function text() { return "string"; }
    function get() { return 2; }
    enum E { X = text(), Y = true, Z = {}, T = get(), A }
    const enum C { X = get(), Y = 'x' }
    enum R { Later = End, End = 2 }
    enum S { A = 'a' }
    const label = S[1];`
}))

test('merged classes, functions and enums retain their value and namespace members', () => compare({
  'api.ts': `export class Box {
      private static hidden() { return 1; }
      constructor(public n: number) {}
    }
    export namespace Box {
      export const origin = new Box(0);
      export function read() { return Box.hidden(); }
    }
    export function make(n: number) { return new Box(n); }
    export namespace make { export const version = 1; }
    export enum Mode { First = 1, Last }
    export namespace Mode { export const label = "mode"; }`,
  'use.ts': `import {Box, make, Mode} from './api.js';
    const b = make(Box.origin.n + make.version);
    const values = [Mode.First, Mode.Last];
    const tag = Mode.label;
    const invalid: string = b.n;`,
}, ['use.ts']))

test('runtime namespace placement and merged enum initializer diagnostics match tsgo', () => compare({
  'base.ts': `namespace API { export class Item { constructor(public value: number) {} } }
    namespace Local { export const entry = new Local(); }
    class Local {}
    enum Mode { Start }
    enum Mode { End }`,
  'augment.ts': 'namespace API { export namespace Item { export const initial = new Item(1); } }',
}))

test('const enum names and indexed accesses are restricted to constant member reads', () => compare({
  'enum.ts': `const enum C { X = 2, Y = 'yes' }
    const obj = C;
    const key = 'X';
    const direct = C[key];
    const index = C[0];
    const bad = C['Bad'];
    const x = C.X;
    const v = -C.X;
    const str = C['Y'];
    type T = typeof C;`,
}))

test('the numeric enum object includes readonly members and a readonly reverse index', () => compare({
  'object.ts': `enum E { A = 1, B = 2 }
    var a = E; var a: { readonly A: E.A; readonly B: E.B; readonly [n: number]: string };
    var b = E; var b: { readonly A: E.A; readonly B: E.B };
    var c = E; var c: { A: E.A; B: E.B; [n: number]: string };
    enum S { A = 'a', B = 'b' }
    var s = S; var s: { readonly A: S.A; readonly B: S.B };`
}))

test('newlines separate contextual namespace names from expressions and isolate assignment checks', () => compare({
  'asi.ts': `var namespace: number;
    var n: string;
    namespace
    n
    {}
    namespace Section {
      namespace
      n
      {}
      var value: number;
      value;
    }`,
}))

test('namespace statements retain empty list, reserved word and invalid modifier diagnostics', () => compare({
  'grammar.ts': `namespace N {
    var;
    let;
    const;
    public function read() { return 1; }
    static var x = 2;
  }`,
}))

test('namespace aliases retain constructors and distinguish type-only origins', () => compare({
  'names.ts': `namespace Types { export interface Point { x: number } }
    namespace Model { export class Line { constructor(public start: Types.Point) {} } }
    namespace API {
      export import T = Types;
      export import L = Model.Line;
      export const origin: T.Point = {x: 1};
    }
    const point: API.T.Point = API.origin;
    const line = new API.L(point);
    const x: number = line.start.x;
    const bad = Types;`
}))

test('invalid index domains are excluded while string and number unions keep both signatures', () => compare({
  'index.ts': `let bad: { [x: any]: number };
    let wrong: { [x: boolean]: number };
    let key: { [x: "x"]: number };
    let obj: { [x: {a: string}]: number };
    let valid: { [x: string | number]: number };`
}))

test('class expressions contextualize static function fields and preserve method diagnostics', () => compare({
  'static.ts': `interface Handler { handle(value: { id: number }): void }
    function arrow(): Handler {
      return class { static handle = value => { const id = value.id; }; }
    }
    function expr(): Handler {
      return class { static handle = function(value) { const bad: string = value.id; }; }
    }
    function method(): Handler {
      return class { static handle(value) { return value.id; } }
    }`,
}))

test('a union in an intersection remains assignable as a whole and preserves grouping', () => compare({
  'intersection.ts': `interface A { a: number }
    interface B { b: number }
    interface C { c: number }
    interface D { d: number }
    declare const both: (A | B) & (C | D);
    const left: A | B = both;
    const right: C | D = both;
    const wrong: A = both;
    const partial: A | C = both;`,
}))

test('async bodies check resolved returns and expose promises to their callers', () => compare({
  'async.ts': `async function num() { return 7; }
    async function ready(x: number): Promise<number> { return x; }
    async function wrong(): Promise<number> { return 'bad'; }
    async function bad(): number { return 1; }
    async function noop() {}
    const fn = async () => 'tag';
    const one = num();
    const two = ready(1);
    const three = noop();
    const invalid: number = num();`
}))

test('await recursively unwraps PromiseLike and distributes across unions in nested scopes', () => compare({
  'async.ts': `async function nested(n: PromiseLike<Promise<number>>) {
      const inner = () => 2;
      const v = await n;
      const k = inner();
      return v;
    }
    async function combine(p: Promise<string> | number | undefined) {
      const v = await p;
      const bad: boolean = v;
      return v;
    }
    declare const source: PromiseLike<Promise<number>>;
    const promise = nested(source);
    const values = combine(1);`
}))

test('await diagnostics use the enclosing function or namespace and the keyword span', () => compare({
  'await.ts': `declare function read(): Promise<number>;
    function outer() { const x = await read(); }
    namespace N { const x = await read(); }
    async function valid() {
      const x = await read();
      const sync = () => await read();
    }`
}))

test('await inspects structural thenables, invalid callbacks and recursive handlers', () => compare({
  'handlers.ts': `interface Delay<T> { then(done: (value: T) => void): void }
    interface Bad { then(handler: number): void }
    interface Loop { then(handler: (value: Loop) => void): void }
    interface Field { then: string }
    declare const o: Delay<Promise<string>>, b: Bad, l: Loop, f: Field;
    async function test() {
      const s = await o;
      const v = await b;
      const z = await l;
      const w = await f;
    }
    async function err() { return b; }
    async function cycle() { return l; }
    const t = err();
    const u = cycle();
    let a: Awaited<Bad>;
    let obj: Awaited<Field>;`
}))

test('generic await is deferred until substitution and preserves primitive bounds', () => compare({
  'generic.ts': `async function read<T>(p: Promise<T>) { const v = await p; return v; }
    async function constrained<T extends string>(x: T) { const v = await x; return v; }
    type Resolved<T> = Awaited<T>;
    declare const nested: Promise<Promise<number> | undefined>;
    const inner: Awaited<typeof nested> = 5;
    const bad: Resolved<Promise<string>> = 5;
    async function other() { const v = await nested; return v; }`
}))

test('promise executors take their result type from annotations, returns and awaited expressions', () => compare({
  'executor.ts': `interface Obj { key: "value"; }
    async function read(): Promise<Obj> {
      const obj: Obj = await new Promise(resolve => resolve({key: "value"}));
      return new Promise(resolve => resolve({key: "value"}));
    }
    const one = Promise.resolve(3);
    const two = Promise.resolve(one);
    const done = Promise.resolve();
    const failed = Promise.reject("no");
    const empty = new Promise(resolve => resolve());
    const val = new Promise<number>(resolve => resolve('bad'));
    const typed: Promise<string> = new Promise(resolve => resolve('s'));
    const nested: Awaited<Promise<Promise<string>>> = "foo";
    async function unwrap<T>(p: Promise<T>) { return await p; }
    const n = unwrap(one);
    function shadow(Promise: new (n: number) => Obj) { const other = new Promise(3); }`
}))

test('a void callback context permits resolving an async promise without a value', () => compare({
  'void.ts': `declare function run(f: () => void): void;
    run(async () => { return new Promise((ok, fail) => { ok(); }); });
    const callback: () => void = async () => new Promise(ok => ok());
    const empty = new Promise<void>(resolve => resolve());
    const invalid = new Promise<number>(resolve => resolve());
    const typed: Promise<number> = new Promise(resolve => resolve('bad'));`
}))

test('mapped Awaited applies by position to arrays, labeled tuples and rest elements', () => compare({
  'mapped.ts': `type Values<T> = { [P in keyof T]: Awaited<T[P]> };
    declare function resolveAll<T extends unknown[] | []>(input: T): Values<T>;
    declare const fixed: [Promise<string>, Promise<number>];
    declare const labeled: [first: Promise<string>, last: Promise<number>, ...rest: Promise<boolean>[]];
    declare const list: Promise<string>[];
    const a = resolveAll(fixed);
    const b = resolveAll(list);
    const c = resolveAll(labeled);
    const d = resolveAll([1, 'hi']);
    const e = resolveAll([1, 'hi'] as const);
    const wrong: boolean = a[0];`
}))

test('Promise.all keeps positions, empty tuples and contextual async mapper results', () => compare({
  'all.ts': `async function add(n: number) { return n + 1; }
    const a = Promise.all([add(1), "ok", true]);
    const b = Promise.all([1, "x", Promise.resolve(2)] as const);
    const c = Promise.all([Promise.resolve(2), undefined]);
    const d = Promise.all([]);
    const e = Promise.all([1, 2].map(async n => n + 1));
    async function f() {
      const nums = await e;
      const rows: [number,string][] = await Promise.all([1, 2].map(async n => [n, "ok"]));
      const labels: string[] = await e;
      const mixed = await a;
    }
    const fastest = Promise.race([Promise.resolve("a"), 1]);
    const never = Promise.race([]);`
}))

test('async modifier placement and defaults retain distinct diagnostics', () => compare({
  'modifiers.ts': `async type Wrong = number;
    async class C { async constructor() {} async get value() {} }
    async interface I {}
    declare async function f(): Promise<void>;
    async function bad(x = await 1) { delete await 1; }
    function selfDefault(n = n) {}
    function typed(n: number = n) {}`
}))

test('a missing await operand keeps the parameter error and inferred arrow signature', () => compare({
  'missing.ts': 'const f = async (a = await): Promise<void> => {};',
}))

test('generator calls expose distinct yielded, returned and sent values', () => compare({
  'generator.ts': `function* empty() {}
    function* once() { yield 1; return true; }
    function* many() { yield 1; yield 3; return false; }
    function* paired() { const x: string = yield 3; const y: boolean = yield x; return y; }
    function* nested() { const x = yield* once(); return x; }
    const a = empty(), b = once(), c = many(), d = paired(), e = nested();
    const reply = b.next();
    const val = reply.value;
    const done = reply.done;`
}))

test('generator input is checked at next calls, spreads, destructuring and delegation', () => compare({
  'input.ts': `declare const gen: Generator<number, string, boolean>;
    const first = gen.next();
    const sent = gen.next(true);
    const wrong = gen.next(2);
    const early = gen.return("ok");
    const spread = [...gen];
    const [value] = gen;
    function* nested(): Generator<number, void, string> { yield* gen; }`
}))

test('call, apply and bind preserve receivers, argument lists and callback results', () => compare({
  'calls.ts': `function combine(this: {n: number}, flag: boolean, x: number, suffix?: string) {
      return flag ? this.n + x : x;
    }
    const ctx = {n: 3};
    const r1 = combine.call(ctx, true, 5);
    const r2 = combine.apply(ctx, [false, 3]);
    const bound = combine.bind(ctx, true);
    const r3 = bound(6);
    const bad = combine.apply(ctx, [1, 2]);
    const fail = combine.call({}, true, 2);
    const bad2 = bound("x");
    function other() {}
    function run() {
      const capture = async () => arguments;
      const n = arguments.length;
      const v = other.apply(this, arguments);
    }`
}))

test('destructured parameters infer optional inputs and bind defaulted values inside the body', () => compare({
  'pattern.ts': `const f = ({x, y: label, z = false}) => label;
    const g = ([x, y = 1]) => y;
    const h = async ({[missing]: x}) => x;
    const i = ([n, ...rest]) => rest;
    const j = ({a, nested: {b}}) => b;`
}))

test('classes extending an awaited expression retain constructor, instance and static types', () => compare({
  'base.ts': `class Base { constructor(public n: number) {} static version = 2; read() {return this.n;} }
    declare function load(): Promise<typeof Base>;
    async function run() {
      class Derived extends (await load()) {}
      const d = new Derived(1);
      const k = d.read();
      const version = Derived.version;
      const bad = new Derived("bad");
    }`
}))
