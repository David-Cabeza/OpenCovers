# Legal templates for OpenCovers Cloud

Status: draft 2026-12. No lawyer has reviewed these files, and none of them is legal advice. Nobody signs the processor agreement until a lawyer has seen it (decided 2026-12-27). They are templates built by the project from public sources (the GDPR, Spain's LOPDGDD, AEPD guidance) and from what the code in this repository does today. They do not claim that anyone who uses them complies with any law.

OpenCovers Cloud is the paid service that runs one OpenCovers instance per restaurant. The restaurant is assumed to be the controller of its guests' data and the provider of OpenCovers Cloud its processor. That split is an assumption of the owner, not verified ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), open point 2).

The three templates are in Spanish (Spain), because the restaurant reads and signs them.

| File | What it is |
| --- | --- |
| [contrato-encargo-tratamiento.md](contrato-encargo-tratamiento.md) | The data processing agreement (GDPR art. 28) between the restaurant and the provider, with annexes A (description of the processing), B (security measures) and C (subprocessors). |
| [subencargados.md](subencargados.md) | The subprocessor list, what each one sees, where, on what transfer basis, and how changes are announced. Annex C of the agreement points here. |
| [procedimiento-violaciones-seguridad.md](procedimiento-violaciones-seguridad.md) | The personal data breach procedure: detection, roles, steps and time limits, the notice to the restaurant, containment in this stack, and the incident record. |

## Tokens

A token is a name in double braces. It is filled in when the document is prepared for one restaurant, never in this repository.

- `{{LEGAL_NAME}}`, `{{LEGAL_TAX_ID}}`, `{{LEGAL_ADDRESS}}`: the provider's name, tax id and address. The same tokens the site's legal pages use. Never write the real values here.
- `{{CLIENT_NAME}}`, `{{CLIENT_TAX_ID}}`, `{{CLIENT_ADDRESS}}`, `{{CLIENT_CONTACT}}`: the restaurant, as controller.
- `{{PROVIDER_PRIVACY_CONTACT}}`: the address the provider reads for privacy matters and incidents.
- Every other token (`{{HOSTING_PROVIDER}}`, `{{BACKUP_STORAGE_PROVIDER}}` and the rest) is a fact not confirmed yet. Each file lists its own under "Datos por confirmar".

Text between `[CHANGEABLE: ...]` and `[/CHANGEABLE]` depends on the provider being a self-employed person. Rewrite it when the provider becomes a company. The agreement lists those clauses at the top.

A value marked "valor propuesto" is a number the project proposed for a first draft, such as a notice period. It comes from no law and was not measured.
