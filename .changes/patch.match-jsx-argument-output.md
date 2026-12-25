Emit cleaner JSX output that matches TypeScript: braced expressions are no longer wrapped in redundant parentheses, property names are only quoted when they need to be, attribute strings keep their original quote style, and generated strings escape non-ASCII characters.

```tsx
<Card title='Hi' count={n}>{name}</Card>
// before: h(Card, {"title": "Hi", "count": (n)}, (name))
// after:  h(Card, {title: 'Hi', count: n}, name)
```

JSX text and attributes now decode every named HTML entity (such as `&hearts;` and `&mdash;`) instead of a handful, `attr={}` emits `true`, and spread children (`{...items}`) work with `jsx: "react-jsx"` and `"react-jsxdev"`. A `__proto__` attribute is now emitted as a plain property, as TypeScript does.
