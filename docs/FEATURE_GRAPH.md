# Feature Graph 1.1

Implemented in `packages/feature-graph`.

- Deterministic dependency ordering (stable topological sort).
- Missing dependency detection.
- Cycle detection.
- Duplicate ID detection.
- Basic numeric parameter validation.
- Safe removal guard when another feature depends on the target.
- Suppression support in evaluation output.
- `suppressFeature(graph, id, suppressed)` — переключатель подавления узла (UI ◉/○).

This is the parametric history/dependency layer, not a geometric solver. It does not evaluate solids or update B-rep shapes. The next step is mapping each feature node to OCCT operations and storing stable references to generated topology.
