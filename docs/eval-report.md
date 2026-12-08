# Offline eval report: product matching

Deterministic golden set against the recorded public Consum catalog (`fixtures/catalog.json`). No API key, no LLM call. Regenerate with `npm run eval:report`.

| Metric | Result |
|---|---|
| Cases | 28 |
| Cold start: acceptable product | 27/28 |
| Cold start: exactly the bought product | 24/28 |
| Cold start: wrong and not flagged | 0 |
| With order history: exactly the bought product | 27/28 |
| LLM calls | 0 |
| CI gate | pass (cold accepted ≥ 75%, history exact ≥ 90%, silent wrong ≤ 2) |

| Case | List line | Should pick | Cold-start pick | Cold | With history |
|---|---|---|---|---|---|
| line-01 | leche semidesnatada | Leche Semidesnatada Brik 1 L | Leche Semidesnatada Brik 1 L | exact | exact |
| line-02 | leche sin lactosa semidesnatada | Leche sin Lactosa Semidesnatada Brik 1 L | Leche sin Lactosa Semidesnatada Brik 1 L | exact | exact |
| line-03 | bebida de avena | Bebida de Avena Brik 1 L | Bebida de Avena con Calcio Brik 1 L | acceptable | exact |
| line-04 | bebida de soja sin azucar | Bebida de Soja sin Azúcares Añadidos Brik 1 L | Bebida de Soja sin Azúcares Añadidos Brik 1 L | exact | exact |
| line-05 | yogur natural | Yogur Natural Pack de 4 Unidades 4 x 125 Gr | Yogur Natural Pack de 4 Unidades 4 x 125 Gr | exact | exact |
| line-06 | queso cottage | Cottage Natural 0% Materia Grasa 200 Gr | Queso Cottage 175 Gr | acceptable | acceptable |
| line-07 | requesón | Requesón Tarrina 250 Gr | Requesón Tarrina 250 Gr | exact | exact |
| line-08 | huevos | Huevo M 12UD 1 Dc | Huevo M 12UD 1 Dc | exact | exact |
| line-09 | pechuga de pollo | Pechuga Pollo Certificado Origen España | Pechuga Pollo Certificado Origen España | exact | exact |
| line-10 | carne picada vacuno | Preparado Picada de Vacuno 400 Gr | Preparado Picada de Vacuno 400 Gr | exact | exact |
| line-11 | salmón | 2 Lomos de Salmon 300 grs Aprox | 2 Lomos de Salmon 300 grs Aprox | exact | exact |
| line-12 | atún en aceite de oliva | Atún Claro Aceite Oliva Lata 72,5 Gr | Atún Claro Aceite Oliva Lata 72,5 Gr | exact | exact |
| line-13 | tofu | Tofu Bio 400 Gr | Tofu Bio 400 Gr | exact | exact |
| line-14 | garbanzos cocidos | Garbanzo Cocido Frasco 400 Gr | Garbanzo Cocido Frasco 400 Gr | exact | exact |
| line-15 | lentejas cocidas | Lenteja Pardina Cocida Frasco 400 Gr | Lenteja Pardina Cocida Frasco 400 Gr | exact | exact |
| line-16 | arroz largo | Arroz Largo 1 Kg | Arroz Largo 1 Kg | exact | exact |
| line-17 | tomate triturado | Tomate Triturado Lata 800 Gr | Tomate Triturado Lata 800 Gr | exact | exact |
| line-18 | copos de avena | Copos de Avena 500 Gr | Copos de Avena 500 Gr | exact | exact |
| line-19 | cebolla | Cebolla Seca Malla Tubo 1 Kg | Cebolla Seca Malla Tubo 1 Kg | exact | exact |
| line-20 | zanahoria | Zanahoria de Mesa Bolsa 1 Kg | Zanahoria de Mesa Bolsa 1 Kg | exact | exact |
| line-21 | espinacas frescas | Espinacas Bolsa 300 Gr | Espinacas Cortadas 400 Gr | wrong, flagged for review | exact |
| line-22 | plátano | Plátano Canario IGP | Plátano Canario IGP | exact | exact |
| line-23 | champiñones laminados | Champiñón Laminado Peso Variable | Champiñón Laminado Peso Variable | exact | exact |
| line-24 | mantequilla | Mantequilla Pastilla 250 Gr | Mantequilla Pastilla 250 Gr | exact | exact |
| line-25 | aceite de oliva virgen extra | Aceite Oliva Virgen Extra Botella 1 L | Aceite Oliva Virgen Extra Botella 1 L | exact | exact |
| line-26 | pan de molde sin gluten | Pan de Molde sin Gluten Clásico 350 Gr | Pan de Molde Cereales sin Gluten 300 Gr | acceptable | exact |
| line-27 | café molido | Café Molido Natural 250 Gr | Café Molido Natural 250 Gr | exact | exact |
| line-28 | pimiento rojo | Pimiento Rojo | Pimiento Rojo | exact | exact |
