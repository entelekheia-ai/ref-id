# reference/

**Information-oriented** docs: precise, dry, complete descriptions of what exists — public APIs, schemas,
configuration, CLI flags. The reader already knows what they want; help them look it up fast. No tutorials,
no opinions. Mirror the code; when they diverge, the code wins.

- [`the-ref-scheme.md`](the-ref-scheme.md) — the `ref:` identifier scheme and its envelope, rule by rule:
  the expression, the version slot, parse statuses, encodings, qualifiers, comparison and `relate`, the
  digest, and the eight conformance-vector classes. Explains `spec/ref-id.json`, which is the authority.
- [`implementation-differences.md`](implementation-differences.md) — what is known to differ between
  the four implementations, and between releases that carry different versions of the specification.
