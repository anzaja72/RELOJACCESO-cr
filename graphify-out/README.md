Grafo local de Reloj CR (Graphify, AST). Actualizado el 2026-12-06 sobre el commit 97788d9: 1833 nodos, 127 grupos.

Consultas:

```bash
graphify query "¿cómo se calcula la tardanza contra la malla aprobada?"
graphify path "ownDays" "computeWorkday"
graphify explain "updateEmployeeHr"
```

Actualizar después de cambios de código (todo local, sin enviar el código a ningún servicio de IA):

```bash
graphify update . --force --no-cluster   # vuelve a leer el código
graphify cluster-only . --no-label       # agrupa y regenera GRAPH_REPORT.md y graph.html
```

Los nombres de los grupos (`.graphify_labels.json`) se asignan por número de grupo: si el agrupamiento cambia, los nombres viejos quedan en grupos equivocados. Tras reagrupar, vuelva a nombrarlos según el archivo dominante de cada grupo (o con `graphify label .` si acepta enviar los nombres del código a un servicio de IA). `cluster-only` deja un respaldo en `graphify-out/<fecha>/`: bórrelo, el grafo anterior ya está en git.
