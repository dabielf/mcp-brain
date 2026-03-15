# Lead Acquisition — Consulting IA à La Réunion

## Contexte

François est consultant implémentation IA basé à La Réunion (Plaine des Palmistes), auto-entrepreneur, zéro réseau local, zéro pipeline client. Site consulting en ligne (aiconsult.frandab.com), profil LinkedIn actif mais orienté dev. Pas de véhicule → 100% digital. Objectif : décrocher un premier audit (300€ HT) en 2-3 semaines.

## Scope

Consulting IA uniquement (pas de dev web pour l'instant).

## Stratégie

Cold outreach digital via LinkedIn, semi-manuel au début, progressivement automatisé avec n8n.

---

## 1. Repositionnement LinkedIn (profil FR uniquement)

Le profil EN reste orienté dev. Le profil FR est repositionné consulting IA.

### Headline FR
```
Consultant Implémentation IA · La Réunion — J'automatise les opérations des PME locales
```

### À propos FR
```
L'IA peut transformer votre entreprise. Mais entre "comprendre le potentiel" et "avoir un système qui tourne", il y a un gouffre.

C'est là que j'interviens. Je ne fais pas de la théorie — j'audite vos opérations, j'identifie les gains concrets, et je mets en place les automatisations. Vous repartez avec des outils qui tournent et une équipe formée.

Exemples concrets :
→ Cabinet comptable : tri automatique des pièces jointes, 4h/sem → 30 min
→ Agence de com' : génération de premiers jets de briefs en 5 min au lieu de 2h
→ Restaurant/Hôtel : assistant IA qui gère les questions récurrentes sur tous vos canaux

11 ans de développement logiciel (TypeScript, React, architecture cloud). Aujourd'hui je mets cette expertise au service des entreprises réunionnaises.

→ Audit stratégique : 300€ HT, une demi-journée, un plan d'action chiffré.
Prenez rendez-vous : aiconsult.frandab.com
```

### Expérience FR
Ajouter en tête :
```
Consultant Implémentation IA — Indépendant
Depuis 2026 · La Réunion

Audit, implémentation et formation IA pour PME.
Technologies : n8n, Cloudflare Workers, APIs IA, workflows d'automatisation.
```

Les expériences dev existantes restent — elles servent de crédibilité.

### Section "Featured"
- Lien vers aiconsult.frandab.com avec une image/bannière du site

---

## 2. Cold Outreach — Templates de messages

### Stratégie de message
- Court (3-5 lignes max)
- Spécifique au business de la personne (pas de copier-coller générique)
- Un quick win IA concret pour leur secteur
- Pas de vente directe — ouvrir une conversation

### Template : demande de connexion (max 300 car.)
```
Bonjour [Prénom],

Je suis consultant IA à La Réunion — j'aide les [secteur] à automatiser leurs tâches répétitives. J'ai repéré [observation spécifique sur leur activité]. Ça pourrait vous faire gagner pas mal de temps.

Ouvert à en discuter ?
```

### Template : message après connexion acceptée
```
Merci pour la connexion [Prénom] !

Pour vous donner une idée concrète : j'ai documenté un cas où un [secteur similaire] a réduit de 87% le temps passé sur [tâche spécifique] grâce à un workflow IA simple.

Si ça vous intéresse, je peux vous montrer ce que ça donnerait pour [nom de leur entreprise]. Un appel de 15 min suffit.

Bonne journée,
François
```

### Template : follow-up (J+5 si pas de réponse)
```
[Prénom], je me permets un petit suivi. Je sais que le quotidien d'un [rôle] ne laisse pas beaucoup de temps pour explorer de nouveaux outils.

Si jamais le sujet vous intéresse un jour, mon calendrier est ouvert : aiconsult.frandab.com

Pas de relance de ma part après ça — je préfère que ça vienne de vous. Bonne continuation !
```

Note : le dernier message est volontairement "soft close" — pas de pression, respecte le refus implicite. Un seul follow-up max.

Note : ces templates sont des bases de référence. En pratique, utiliser le **Prompt 2** (section 6) dans l'extension Claude sur Chrome pour générer des messages personnalisés par prospect.

---

## 3. Sourcing de prospects (semi-manuel → automatisé)

### Phase 1 — Semi-manuel (semaine 1)
- **LinkedIn Search** : filtrer par localisation "La Réunion" + rôles (gérant, directeur, fondateur, responsable)
- **Secteurs prioritaires** : ceux avec le plus de tâches répétitives automatisables
  - Cabinets comptables / expertise comptable
  - Agences (com, immo, tourisme)
  - Hôtellerie / restauration
  - Professions libérales (avocats, notaires)
  - PME industrielles / logistique
- **Volume** : 5-10 demandes de connexion par jour (rester sous les radars LinkedIn)
- **Tracking** : Google Sheet CRM (créée via Gemini in Sheets avec le **Prompt 3**, section 6). Colonnes : Nom, Entreprise, Secteur, Date contact, Statut (envoyé / accepté / répondu / appel / audit), Notes, et plus

### Phase 2 — Automatisé (semaines 2-3, n8n)

*Volontairement high-level — on spécifiera les workflows n8n concrets quand la phase 1 aura validé l'approche et les secteurs qui répondent.*

- **API Sirene** (api.insee.fr / data.gouv.fr) : source officielle et gratuite du registre des entreprises françaises. Filtrer par code commune (La Réunion = département 974), code NAF (secteur d'activité), et statut actif. Retourne : raison sociale, adresse, activité, date de création. Base idéale pour constituer une liste de prospects par secteur.
- Recherche complémentaire manuelle assistée (LinkedIn Search, annuaires locaux)
- Enrichissement contacts (croiser Sirene avec LinkedIn pour trouver le dirigeant, email pro si disponible)
- Alertes quand un prospect répond ou accepte la connexion
- Séquence follow-up automatique (le message J+5)
- Dashboard simple des stats (taux de réponse par secteur, par template)

### Stack n8n
- Hébergement : décision reportée à la semaine 2 (options : VPS type Hetzner, ou self-hosted local)
- Intégrations : Google Sheets, email (Google Workspace), notifications
- Pas d'automatisation de l'envoi LinkedIn lui-même (risque de ban) — n8n gère le pipeline et les rappels, l'humain envoie

---

## 4. Timeline

| Semaine | Actions | Objectif |
|---------|---------|----------|
| 1 | Profil LinkedIn FR repositionné. Premiers messages envoyés (5-10/jour). Google Sheet en place. | 30-50 connexions envoyées |
| 2 | n8n installé. Recherche prospects semi-automatisée. Continue l'outreach. | Premières réponses, affiner les templates |
| 3 | Follow-ups automatisés. Pipeline qui tourne. | Premier appel / premier audit |
| 4+ | Itérer sur les templates. Commencer du contenu LinkedIn (build in public). | Pipeline stable |

## 5. Métriques

- **Connexions envoyées / jour** : 5-10
- **Taux d'acceptation** : objectif >30%
- **Taux de réponse** : objectif 5-15%
- **Conversations → appels** : objectif 20%
- **Appels → audits** : objectif 30%
- **Funnel (sur 3 semaines à 10/jour)** : ~150 connexions → ~45 acceptées → ~5-7 réponses → ~1-2 appels → 1 audit

## 6. Prompts Claude (extension Chrome)

Prompts complets à utiliser avec l'extension Claude sur Chrome, directement sur LinkedIn.

### Prompt 1 : Repositionnement du profil FR

```
Tu es un expert en personal branding LinkedIn pour les consultants B2B.

Je suis François Dabiel, consultant implémentation IA basé à La Réunion. J'ai 11 ans d'expérience en développement logiciel (TypeScript, React, architecture cloud) et je me suis reconverti en consultant IA pour PME locales. Mon offre : audit stratégique (300€ HT, demi-journée), sprint d'implémentation (1-3 jours), et accompagnement mensuel optionnel.

Mon site : aiconsult.frandab.com

Mon profil LinkedIn a deux versions linguistiques. La version EN reste orientée développeur. Tu m'aides à refaire la version FR uniquement, orientée consulting IA.

Je suis actuellement sur mon profil LinkedIn FR. Voici ce que je veux que tu fasses :

1. **Headline** — Propose-moi une headline FR percutante (max 220 caractères) qui dit : consultant IA, La Réunion, j'automatise les opérations des PME. Voici une base de départ :
   "Consultant Implémentation IA · La Réunion — J'automatise les opérations des PME locales"
   Améliore-la si tu peux.

2. **À propos** — Réécris ma section "À propos" FR avec cette structure :
   - Accroche : le gap entre "comprendre l'IA" et "avoir un système qui tourne"
   - Ce que je fais concrètement (audit, implémentation, formation)
   - 3 exemples concrets avec chiffres (cabinet comptable : 4h→30min, agence de com : briefs 2h→5min, resto/hôtel : assistant IA multicanal)
   - Ma crédibilité : 11 ans de dev
   - CTA : audit 300€ HT + lien vers aiconsult.frandab.com
   Ton : direct, concret, zéro bullshit. Pas de jargon IA creux.

3. **Expérience** — Rédige une entrée d'expérience à ajouter en tête :
   - Titre : "Consultant Implémentation IA"
   - Entreprise : Indépendant
   - Depuis 2026 · La Réunion
   - Description courte : audit, implémentation, formation IA pour PME. Technologies utilisées.

4. **Featured** — Dis-moi exactement quoi mettre en section "À la une" (lien vers mon site avec quel titre/description).

Pour chaque section, donne-moi le texte final prêt à copier-coller. Pas de variantes, pas de "option A / option B" — donne-moi ta meilleure version directement.
```

### Prompt 2 : Cold outreach — Générer un message personnalisé

```
Tu es un expert en cold outreach B2B sur LinkedIn. Tu m'aides à écrire des messages de prospection pour mon activité de consultant IA à La Réunion.

Mon offre : j'audite les opérations des PME, j'identifie les gains concrets, et je mets en place les automatisations IA. Audit stratégique à 300€ HT (demi-journée). Site : aiconsult.frandab.com

Règles strictes pour les messages :
- Maximum 300 caractères pour les demandes de connexion (c'est la limite LinkedIn)
- 3-5 lignes max pour les messages après connexion
- Toujours spécifique au business de la personne — JAMAIS de copier-coller générique
- Un quick win IA concret pour leur secteur
- Pas de vente directe — l'objectif est d'ouvrir une conversation
- Ton : professionnel mais humain, direct, pas commercial
- Pas de "je me permets de", pas de "n'hésitez pas", pas de formules creuses
- UN SEUL follow-up max (J+5), soft close, respecte le refus implicite

Je suis sur le profil LinkedIn de quelqu'un. Voici ce que je vois sur son profil :
[COPIE-COLLE ICI CE QUE TU VOIS : nom, titre, entreprise, secteur, description de l'entreprise si visible. Si le profil est sparse (peu d'infos, pas de description d'entreprise), dis-le — je m'adapterai en me basant sur le titre et le secteur.]

Génère-moi :
1. Le message de demande de connexion (max 300 caractères)
2. Le message à envoyer si la connexion est acceptée
3. Le follow-up J+5 si pas de réponse

Pour le message post-connexion, inclus un exemple concret d'automatisation IA pertinente pour leur secteur/rôle avec un chiffre crédible (temps gagné, réduction de charge).
```

### Prompt 3 : Google Sheet CRM (pour Gemini in Sheets)

```
Crée-moi une Google Sheet de suivi de prospection (mini CRM) pour du cold outreach LinkedIn. Je suis consultant IA à La Réunion et je prospecte des PME locales.

Structure :

Onglet "Prospects" — la table principale :
- Nom (texte)
- Prénom (texte)
- Entreprise (texte)
- Secteur (dropdown : Comptabilité, Agence com/immo/tourisme, Hôtellerie/Restauration, Professions libérales, Industrie/Logistique, Autre)
- Rôle (texte — ex: Gérant, Directeur, Fondateur)
- LinkedIn URL (texte)
- Date premier contact (date)
- Statut (dropdown avec couleurs : Envoyé, Accepté, Répondu, Appel planifié, Audit planifié, Converti, Pas intéressé, Sans réponse)
- Date follow-up (date — quand envoyer le follow-up J+5)
- Notes (texte long)
- Source (dropdown : LinkedIn Search, API Sirene, Recommandation, Autre)

Onglet "Dashboard" :
- Compteurs : total prospects, par statut, par secteur
- Taux de conversion par étape du funnel (envoyé → accepté → répondu → appel → audit)
- Graphique funnel si possible
- Prospects à relancer aujourd'hui (date follow-up = aujourd'hui et statut = "Accepté" ou "Envoyé")

Onglet "Templates" :
- Stocker les 3 templates de messages (connexion, post-acceptation, follow-up) pour référence rapide

Mise en forme :
- Couleurs par statut (vert = converti, bleu = en cours, gris = sans réponse/pas intéressé)
- Filtres sur toutes les colonnes
- Colonnes figées (nom + entreprise visibles quand on scroll)
- Validation de données sur les dropdowns
- Format date : JJ/MM/AAAA
```

## 7. Ce qu'on ne fait PAS (pour l'instant)

- Dev web comme offre séparée
- Site portfolio
- Contenu LinkedIn régulier (viendra naturellement après les premiers clients)
- Publicité payante
- SEO local
- Google Business Profile
