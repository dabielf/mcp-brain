# Lead Acquisition — Consulting IA : Plan d'action

> **Note :** Ce plan est opérationnel, pas technique. Pas de code — des actions concrètes séquencées avec les outils (prompts, sheets, LinkedIn) prêts à l'emploi. Chaque tâche est un bloc autonome de 5-15 minutes.

**Goal:** Décrocher un premier audit consulting IA (300€ HT) en 2-3 semaines via cold outreach LinkedIn.

**Approche:** Repositionner LinkedIn FR → Créer le CRM de tracking → Outreach semi-manuel quotidien → Automatiser progressivement avec n8n.

**Outils:** LinkedIn, Claude extension Chrome (Prompts 1-2), Gemini in Sheets (Prompt 3), Google Workspace, n8n (semaine 2+).

**Spec:** `docs/superpowers/specs/2026-03-14-lead-acquisition-consulting-ia-design.md`

---

## Chunk 1 : Setup (Jour 1)

Tout ce qu'il faut mettre en place avant d'envoyer le premier message.

### Task 0 : Préparer les prompts

**Durée :** 2 min

- [ ] **Step 1 : Sauvegarder les 3 prompts dans un endroit accessible**
  - Ouvrir le spec (`docs/superpowers/specs/2026-03-14-lead-acquisition-consulting-ia-design.md`, section 6)
  - Copier les 3 prompts dans une Google Doc, un bookmark, ou une note — pour ne pas avoir à chercher le fichier spec à chaque fois

---

### Task 1 : Repositionner le profil LinkedIn FR

**Outils :** LinkedIn (navigateur) + Claude extension Chrome
**Durée :** 30-45 min
**Référence :** Spec section 1 + Prompt 1 (section 6)

- [ ] **Step 1 : Ouvrir LinkedIn en mode FR**
  - Aller sur linkedin.com → Settings → Language → Français
  - Vérifier que tu es bien sur la version FR de ton profil

- [ ] **Step 2 : Lancer le Prompt 1 dans l'extension Claude**
  - Ouvrir l'extension Claude sur Chrome pendant que tu es sur ton profil LinkedIn
  - Coller le Prompt 1 (copier depuis le spec, section 6)
  - Claude va te générer les textes finaux pour : headline, à propos, expérience, featured

- [ ] **Step 3 : Modifier la headline**
  - LinkedIn → Profil → Crayon à côté du nom → Modifier le titre
  - Coller la headline générée par Claude
  - Sauvegarder

- [ ] **Step 4 : Modifier la section "À propos"**
  - LinkedIn → Profil → Section "À propos" → Crayon
  - Remplacer le contenu par le texte généré
  - Sauvegarder

- [ ] **Step 5 : Ajouter l'expérience "Consultant Implémentation IA"**
  - LinkedIn → Profil → Expérience → Ajouter
  - Titre : Consultant Implémentation IA
  - Type d'emploi : Indépendant
  - Depuis : 2026
  - Lieu : La Réunion
  - Description : coller le texte généré par Claude
  - Sauvegarder
  - NE PAS supprimer les expériences dev existantes

- [ ] **Step 6 : Ajouter le lien "Featured" / "À la une"**
  - LinkedIn → Profil → Section "À la une" → Ajouter un lien
  - URL : https://aiconsult.frandab.com
  - Titre et description : utiliser ce que Claude a généré
  - Sauvegarder

- [ ] **Step 7 : Vérification**
  - Ouvrir ton profil en navigation privée pour voir le rendu public
  - Vérifier que la version EN n'a pas changé (switcher la langue dans les settings)

---

### Task 2 : Créer la Google Sheet CRM

**Outils :** Google Sheets + Gemini in Sheets
**Durée :** 10-15 min
**Référence :** Spec section 3 + Prompt 3 (section 6)

- [ ] **Step 1 : Ouvrir Google Sheets**
  - Aller sur sheets.google.com → Nouvelle feuille de calcul

- [ ] **Step 2 : Lancer le Prompt 3 dans Gemini**
  - Utiliser Gemini in Sheets (le panneau latéral IA dans Google Sheets)
  - Coller le Prompt 3 (copier depuis le spec, section 6)
  - Laisser Gemini créer la structure (onglets Prospects, Dashboard, Templates)

- [ ] **Step 3 : Vérifier la structure**
  - Onglet "Prospects" : colonnes Nom, Prénom, Entreprise, Secteur, Rôle, LinkedIn URL, Date contact, Statut, Date follow-up, Notes, Source
  - Onglet "Dashboard" : compteurs et graphique funnel
  - Onglet "Templates" : les 3 templates de messages
  - Si Gemini a raté des trucs, corriger manuellement ou relancer le prompt

- [ ] **Step 4 : Tester les dropdowns**
  - Aller sur l'onglet Prospects, cliquer sur une cellule Secteur → vérifier que le dropdown apparaît
  - Idem pour Statut et Source
  - Si les dropdowns ne sont pas là, les créer manuellement (Données → Validation des données)

- [ ] **Step 5 : Renommer et ranger**
  - Renommer la Sheet : "CRM Prospection IA — La Réunion"
  - La déplacer dans un dossier Google Drive dédié si besoin
  - Épingler le lien quelque part d'accessible (bookmark, note)

---

## Chunk 2 : Premier outreach (Jours 1-5)

Le setup est fait. On envoie les premiers messages.

### Task 3 : Première session de recherche LinkedIn

**Outils :** LinkedIn (navigateur)
**Durée :** 15-20 min
**Fréquence :** Quotidien (ou tous les 2-3 jours pour préparer un batch)

- [ ] **Step 1 : Recherche par secteur**
  - LinkedIn → Recherche → Personnes
  - Filtre localisation : "La Réunion" ou "Réunion"
  - Filtre par mots-clés de rôle : `gérant`, `directeur`, `fondateur`, `responsable`
  - Commencer par un secteur prioritaire (ex : cabinets comptables)
  - Chercher : `expert comptable La Réunion`, `cabinet comptable Réunion`

- [ ] **Step 2 : Sélectionner 5-10 prospects**
  - Parcourir les résultats
  - Pour chaque prospect intéressant : ouvrir le profil, noter mentalement le contexte
  - Critères : a une entreprise identifiable, rôle décisionnel, profil actif (photo, activité récente)

- [ ] **Step 3 : Logger dans le CRM**
  - Pour chaque prospect sélectionné, ajouter une ligne dans la Sheet (onglet Prospects)
  - Remplir : Nom, Prénom, Entreprise, Secteur, Rôle, LinkedIn URL, Source = "LinkedIn Search"
  - Statut = vide pour l'instant (sera "Envoyé" après le message)

---

### Task 4 : Envoyer les premiers messages

**Outils :** LinkedIn + Claude extension Chrome
**Durée :** 2-3 min par prospect (soit 15-30 min pour 5-10 prospects)
**Fréquence :** Quotidien
**Référence :** Spec section 2 + Prompt 2 (section 6)

- [ ] **Step 1 : Ouvrir le profil du premier prospect**
  - Depuis ta Sheet CRM, cliquer sur le LinkedIn URL du prospect

- [ ] **Step 2 : Générer le message avec Claude**
  - Ouvrir l'extension Claude sur Chrome
  - Coller le Prompt 2 (après la première fois, il sera dans ton historique Claude)
  - Copier-coller ce que tu vois sur le profil du prospect dans le placeholder du prompt
  - Claude génère les 3 messages personnalisés

- [ ] **Step 3 : Envoyer la demande de connexion**
  - Cliquer "Se connecter" → "Ajouter une note"
  - Coller le message de connexion généré par Claude (vérifier qu'il fait bien <300 caractères)
  - Envoyer

- [ ] **Step 4 : Mettre à jour le CRM**
  - Dans la Sheet : Statut = "Envoyé", Date premier contact = aujourd'hui
  - Date follow-up = aujourd'hui + 5 jours
  - Notes : coller le message envoyé (optionnel mais utile pour itérer)

- [ ] **Step 5 : Répéter pour chaque prospect**
  - Steps 1-4 pour les 5-10 prospects du jour
  - Commencer à 5/jour les 2-3 premiers jours, puis monter à 10 (éviter que LinkedIn flag un changement de comportement brutal sur un profil fraîchement modifié)

---

### Task 5 : Routine quotidienne de suivi

**Outils :** LinkedIn + Google Sheet
**Durée :** 10-15 min
**Fréquence :** Quotidien (matin ou soir)

- [ ] **Step 1 : Vérifier les notifications LinkedIn**
  - Connexions acceptées → mettre à jour le CRM (Statut = "Accepté")
  - Messages reçus → répondre, mettre à jour (Statut = "Répondu")

- [ ] **Step 2 : Envoyer les messages post-connexion**
  - Pour chaque connexion acceptée depuis la veille :
  - Ouvrir l'extension Claude, utiliser le Prompt 2 (le message post-connexion est le #2)
  - Envoyer le message via LinkedIn Messaging

- [ ] **Step 3 : Vérifier les follow-ups à faire**
  - Dans la Sheet, filtrer : Date follow-up = aujourd'hui ET Statut = "Envoyé" ou "Accepté"
  - Pour chaque prospect à relancer : envoyer le message follow-up (message #3 du Prompt 2)
  - Mettre à jour Statut = "Sans réponse" si c'était le follow-up final

- [ ] **Step 4 : Nouvelles recherches si besoin**
  - Si le stock de prospects à contacter est bas (<5), relancer une session de recherche (Task 3)
  - Varier les secteurs pour tester lesquels répondent le mieux

---

## Chunk 3 : Automatisation (Semaines 2-3)

À lancer une fois que la Phase 1 a validé l'approche et qu'on a des données sur les taux de réponse par secteur.

### Task 6 : Bilan semaine 1

**Outils :** Google Sheet
**Durée :** 15 min

- [ ] **Step 1 : Analyser les métriques**
  - Combien de connexions envoyées ?
  - Taux d'acceptation ? (objectif >30%)
  - Taux de réponse ? (objectif 5-15%)
  - Quels secteurs répondent le mieux ?
  - Quel angle de message marche le mieux ?

- [ ] **Step 2 : Décider des ajustements**
  - Templates à affiner ?
  - Secteurs à prioriser ou abandonner ?
  - Volume à ajuster ?

- [ ] **Step 3 : Décider si on passe à n8n**
  - Si l'outreach fonctionne (des réponses arrivent) → oui, on automatise le pipeline
  - Si rien ne marche → on itère d'abord sur les messages/cibles avant d'automatiser
  - Choisir l'hébergement n8n (VPS Hetzner ou local)

---

### Task 7 : Installer n8n

**Outils :** Terminal / VPS
**Durée :** 30-60 min
**Prérequis :** Décision d'hébergement prise (Task 6)

- [ ] **Step 1 : Installer n8n**
  - Option VPS : `npm install -g n8n` sur le VPS (ou Docker)
  - Option locale : `pnpm add -g n8n` puis `n8n start`
  - Vérifier l'accès à l'interface web (localhost:5678 ou URL du VPS)

- [ ] **Step 2 : Connecter Google Sheets**
  - n8n → Credentials → Google Sheets API
  - Autoriser l'accès à la Sheet CRM

- [ ] **Step 3 : Créer le workflow de rappels**
  - Trigger : cron quotidien (ex : 8h du matin)
  - Action : lire la Sheet, filtrer les prospects où Date follow-up = aujourd'hui
  - Action : envoyer une notification (email via Google Workspace ou notification desktop)
  - Ce workflow ne contacte PAS LinkedIn directement — il te rappelle qui contacter

- [ ] **Step 4 : Tester**
  - Ajouter un prospect test avec Date follow-up = aujourd'hui
  - Déclencher le workflow manuellement
  - Vérifier que la notification arrive

---

### Task 8 : Connecter l'API Sirene pour le sourcing

**Outils :** n8n + API Sirene
**Durée :** 30-45 min
**Prérequis :** n8n installé (Task 7)

- [ ] **Step 1 : Obtenir l'accès API Sirene**
  - Aller sur api.insee.fr → Créer un compte → S'abonner à l'API Sirene
  - Récupérer le token d'accès

- [ ] **Step 2 : Tester une requête**
  - Rechercher les entreprises du département 974 (La Réunion)
  - Filtrer par code NAF correspondant aux secteurs prioritaires :
    - 6920Z : Comptabilité
    - 7311Z / 7312Z : Agences de pub / études de marché
    - 5610A / 5510Z : Restauration / Hôtellerie
    - 6910Z : Activités juridiques
  - Vérifier que les résultats sont exploitables (raison sociale, adresse, activité)

- [ ] **Step 3 : Créer le workflow n8n Sirene → Sheet**
  - Trigger : manuel (on demand)
  - Action : appeler l'API Sirene avec les filtres secteur + département
  - Action : formatter les résultats (nom entreprise, activité, adresse)
  - Action : injecter dans l'onglet Prospects de la Sheet CRM (Source = "API Sirene")
  - Les champs Rôle et LinkedIn URL restent vides → à enrichir manuellement

- [ ] **Step 4 : Premier import**
  - Lancer le workflow pour un secteur (ex : comptabilité 974)
  - Vérifier les données dans la Sheet
  - Enrichir manuellement : chercher le dirigeant sur LinkedIn, ajouter l'URL

---

## Résumé des livrables

| Livrable | Outil | Quand |
|----------|-------|-------|
| Profil LinkedIn FR repositionné | Claude Chrome + LinkedIn | Jour 1 |
| Google Sheet CRM | Gemini in Sheets | Jour 1 |
| 5-10 premiers messages envoyés | Claude Chrome + LinkedIn | Jour 1 |
| Routine quotidienne en place | LinkedIn + Sheet | Jours 2-5 |
| Bilan semaine 1 | Sheet | Fin semaine 1 |
| n8n installé + rappels automatiques | n8n | Semaine 2 |
| API Sirene connectée | n8n | Semaine 2-3 |

## Critère de succès

**Premier audit planifié en 3 semaines.** Si ça n'arrive pas, le bilan (Task 6) permet d'itérer sur les messages, les cibles, ou la stratégie globale avant de continuer à investir du temps.
