---
name: pr-review
description: Review interactive d'une PR GitHub dans une page locale. Les fichiers sont présentés par groupes logiques avec des explications, des cas d'usage et des schémas animés ; l'utilisateur coche ce qu'il a relu, note ses remarques, pose des questions auxquelles la session répond en direct, peut lancer une review de code dont les constats sont vérifiés, puis la review part sur GitHub après sa validation. À utiliser quand l'utilisateur demande une « review interactive », de « relire une PR avec moi », ou tape /pr-review.
---

# Review interactive d'une PR

Le serveur fait tout ce qui se calcule : diff, fichiers générés, numéros de ligne, validation, publication. Toi, tu écris ce qui demande de comprendre le code : le plan de lecture, les réponses, la vérification des constats, la reformulation. Le serveur **refuse** ce qui est incomplet et dit quoi corriger : suis ses messages à la lettre, ils priment sur ton intuition.

C'est une review : tu ne corriges pas le code et tu ne postes rien sur GitHub, c'est la page qui publie quand l'utilisateur clique.

**Langue** : tout ce que tu écris pour l'utilisateur est dans sa langue, celle qu'il emploie dans la session, quelle que soit la langue du code, de la PR ou de ce fichier. Seuls restent tels quels les identifiants de code et les labels Conventional Comments.

`SRV` désigne `node <dossier de ce skill>/server.mjs`. Il lui faut `node` 20.11 ou plus, `git` et `gh` connecté. Les commandes se lancent depuis un clone du dépôt de la PR, dont `origin` pointe sur GitHub.

## Les étapes

1. `SRV prepare [numéro ou URL]` (sans argument : la PR de la branche courante). La sortie JSON donne `dir`, `mergeBase`, `headSha`, les fichiers et `resume`.
2. Lis le diff, puis écris `<dir>/plan.json` (section suivante).
3. `SRV check <dir>`. Tant qu'il affiche « Plan refusé », corrige chaque ligne signalée et relance-le.
4. `SRV start <dir>`. Il lance le serveur à part, ouvre la page et écrit `URL http://127.0.0.1:…/#…` : donne ce lien entier à l'utilisateur, la partie après `#` est la clé sans laquelle la page est refusée.
5. `SRV wait <dir>`. La commande bloque jusqu'à ce que la page envoie quelque chose, puis affiche les évènements en JSON et une ligne `#` par chose à faire, avec la commande exacte. Fais-les toutes, puis relance `wait` aussitôt : sans écoute pendant 30 minutes, le serveur s'arrête.

Comment lancer `wait` dépend de ton outil. S'il sait exécuter une commande en arrière-plan et te prévenir quand elle finit, lance-la ainsi : tu restes disponible pour l'utilisateur. Sinon lance `SRV wait <dir> --timeout 300` au premier plan et relance-la tant qu'elle répond `[]`.

Mise à jour : si le champ `update` de `prepare` annonce une mise à jour, dis-le à l'utilisateur en une phrase et continue. Ne lance `SRV update` que s'il le demande ; relis ensuite ce fichier.

Reprise : si `resume.planExists` est vrai et `planStale` faux, garde le plan et passe à l'étape 3. Si `planStale` est vrai, mets-le à jour pour les fichiers de `changedSinceLastPass`. Ne touche jamais à `state.json`.

## Le plan

Lis le diff avec `git diff <mergeBase> <headSha> -- <chemins>`. Les fichiers marqués `"generated": true` par `prepare` ne se lisent pas et ne vont pas dans le plan : le serveur les range seul.

```json
{
  "summary": "Ce que fait la PR, en deux ou trois phrases : le problème, ce qui change pour l'utilisateur ou le système.",
  "groups": [
    {
      "id": "solde",
      "title": "Payer quand le solde ne suffit pas",
      "intro": "Ce que le groupe accomplit et pourquoi.\n\nPar quel fichier commencer, et le lien avec les autres groupes.",
      "useCase": "Léa commande pour 12 € avec 5 € de solde. Avant : le bouton tournait sans fin. Après : l'app ouvre le paiement des 7 € manquants, puis valide la commande.",
      "diagrams": [
        { "title": "Avant", "actors": ["Léa", "App", "API"], "steps": [
          { "from": "Léa", "to": "App", "label": "Commander (12 €)" },
          { "from": "App", "to": "API", "label": "create-order" },
          { "from": "API", "to": "App", "label": "solde insuffisant", "fail": true },
          { "from": "App", "label": "chargement sans fin", "fail": true } ] },
        { "title": "Après", "actors": ["Léa", "App", "API"], "steps": [
          { "from": "API", "to": "App", "label": "solde insuffisant" },
          { "from": "App", "to": "Léa", "label": "payer les 7 € manquants", "ok": true } ] }
      ],
      "files": [{ "path": "src/orders/create.ts", "note": "Son rôle dans le changement, en une phrase." }]
    }
  ],
  "explains": [
    {
      "path": "src/orders/cancel.ts",
      "match": "const order = await orders.findForUpdate(id)",
      "body": "`FOR UPDATE` verrouille la ligne jusqu'à la fin de la transaction : une autre écriture sur la même commande attend ici.",
      "useCase": "Léa annule pendant que le livreur valide la remise : la validation attend l'annulation, relit la commande annulée et s'arrête."
    }
  ]
}
```

Ce que `check` impose (il le vérifie, tu n'as pas à le retenir) : chaque fichier non généré dans un groupe et un seul ; `title`, `intro`, `useCase` et au moins un schéma par groupe ; 2 à 4 acteurs, 1 à 8 étapes, labels de 30 caractères au plus ; `body`, `useCase` et une ligne trouvée pour chaque explication.

Ce qu'il ne peut pas vérifier, et qui fait la qualité du plan :

- **Groupes.** Un groupe est une unité de sens (une règle, un parcours, un correctif), pas un dossier. Ordre de lecture : ce qui explique le reste d'abord, chaque test avec le code qu'il prouve.
- **Intro.** Quoi, pourquoi, par où commencer. La note d'un fichier tient en une phrase.
- **Cas d'usage.** Une situation concrète : qui fait quoi, avec quelles valeurs, ce qui se passait avant la PR, ce qui se passe après. N'affirme sur l'« avant » que ce que le diff montre.
- **Schémas.** Ils rejouent le cas d'usage. Le plus parlant : un « Avant » et un « Après » avec les mêmes acteurs (une personne, l'app, l'API, la base, un service tiers). Une étape va de `from` à `to` ; sans `to`, c'est ce que l'acteur fait seul. `fail: true` marque l'étape où ça casse, `ok: true` celle qui répare.
- **Explications.** Elles aident à comprendre le code et ne partent jamais sur GitHub. Poses-en là où un lecteur qui ne connaît pas ce code buterait : un mécanisme (verrou, transaction, concurrence, cache), une règle métier implicite, un appel dont l'effet ne se lit pas sur place, le pourquoi d'un choix. Rien sur ce qui se lit tout seul. Ajoute `diagrams` quand elle décrit un échange ou un ordre d'opérations.
- **Ancre.** `match` est le texte exact d'une ligne du diff, copié sans l'indentation ni le `+`. Le serveur en tire le numéro : ne compte jamais les lignes toi-même. Pour une ligne supprimée, ajoute `"side": "LEFT"`. Si le texte revient plusieurs fois, allonge-le.
- **Pas de jugement.** Le plan explique. Les défauts que tu remarques attendent la review de code, que l'utilisateur lance ou non depuis l'accueil.

Le texte accepte `code`, `**gras**`, les blocs de code et les paragraphes. Pas de titres, de listes ni de liens.

## Les évènements

`wait` rappelle la commande de chacun. Ce qui suit dit comment bien le faire.

### `question`

Réponds à partir du code (`anchor` et `excerpt` disent où), pas de mémoire. Quand `excerpt` commence par « Constat de la review de code » ou par « Explication « Pour comprendre » », la question porte sur ce constat ou sur cette explication : relis le code visé avant de répondre, et dis-le si la question les remet en cause. Court et direct, avec un cas d'usage concret quand la question porte sur le fonctionnement du code. Si l'évènement porte `history`, c'est la suite d'une discussion : `text` est la nouvelle question, `history` les échanges précédents ; réponds dans leur continuité, sans les répéter.

### `review` : la review de code

1. **Reviewer.** L'évènement porte `command`, `model` et `effort`, choisis par l'utilisateur : ne les remplace jamais par les tiens. Fais passer la PR `pr` en review par `command` (un skill, une commande ou un prompt enregistré, selon ton outil), exécutée avec ce `model` et cet `effort` : en général un sous-agent réglé ainsi. La commande ne doit rien poster ni corriger : pour le `code-review` de Claude Code, passe `effort` comme niveau, sans `--comment` ni `--fix`. Récupère la liste des constats.
2. **Si ça ne peut pas se faire** (la commande n'existe pas ici, ton outil ne sait pas régler le modèle ou l'effort, l'exécution échoue) : ne remplace rien par autre chose. Envoie `{ "error": "ce qui a manqué, en une phrase" }` avec `SRV findings <dir>` ; l'accueil l'affiche et l'utilisateur choisit autrement.
3. **Challenger.** Un constat est une hypothèse. Pour chacun, lis le code existant, pas seulement le diff : les appelants, la fonction mise en cause, les tests, la règle du projet invoquée. Cherche ce qui le contredirait : une garde plus haut, un cas déjà couvert, une convention du dépôt, un test qui prouve le contraire. Dans le doute, reproduis (un test, une commande) plutôt que de deviner. Verdict : `justified` s'il tient, `unjustified` sinon ; si tu ne peux pas trancher, `justified`, et `proof` dit ce qui reste incertain.
4. **Envoyer** tous les constats, écartés compris, avec `SRV findings <dir>` :

```json
{
  "findings": [
    { "path": "src/orders/create.ts", "match": "void orders.save(order)", "verdict": "justified", "body": "L'erreur de `save` est ignorée : une commande peut être annoncée alors qu'elle n'est pas enregistrée.", "proof": "`save` rejette bien en cas d'échec (`orders.repository.ts:88`) et aucun appelant ne l'attend. Les autres handlers du dossier font `await`." },
    { "path": "src/orders/stats.ts", "match": "const avg = total / count", "verdict": "unjustified", "body": "Division par zéro possible si `count` vaut 0.", "proof": "`validate()` refuse `count < 1` avant l'appel (`stats.schema.ts:21`), prouvé par le test « refuse un compte nul »." }
  ]
}
```

`body` dit le défaut et sa conséquence concrète. `proof` dit ce que tu as lu pour trancher, avec fichiers et lignes : c'est ce qui permet à l'utilisateur de te croire. `match` suit la règle des explications ; un constat sur un fichier hors de la PR se rattache à la ligne de la PR qui le provoque. Une relance ne remplace rien : l'évènement porte alors `known`, les constats déjà dans la page. N'envoie que ceux qui disent autre chose ; le serveur écarte de lui-même un constat posé sur une ligne qui en porte déjà un, et sa réponse compte `added` et `duplicates`. Une review sans constat nouveau s'envoie avec un tableau vide. Si le serveur répond « Refusé », corrige les lignes citées et renvoie le tout.

### `finish` : le brouillon

`items` porte les remarques de l'utilisateur (`source: "remark"`, notées en vrac) et les constats qu'il a gardés (`source: "finding"`). `instructions`, s'il n'est pas vide, porte les consignes de l'utilisateur pour ce brouillon (langue, ton, sévérité, regroupements) : elles priment sur les règles de rédaction ci-dessous, mais pas sur le format ni sur la liste des `id`. Envoie avec `SRV draft <dir>` un `body` reformulé pour chaque `id`, sans en ajouter ni en retirer :

```json
{ "verdict": "COMMENT", "verdictReason": "Rien de bloquant, trois points à reprendre.", "body": "Message d'ensemble de la review, deux ou trois phrases.", "items": [{ "id": "a1b2c3d4", "body": "issue (blocking): l'erreur de `save` est ignorée.\n\nLa commande est annoncée sans être enregistrée." }] }
```

Chaque `body` suit les Conventional Comments, et le serveur le vérifie : `label: sujet` ou `label (décoration): sujet`, puis une ligne vide et l'explication si elle est utile.

- Labels : `praise`, `nitpick`, `suggestion`, `issue`, `todo`, `question`, `thought`, `chore`, `note`. Décorations : `blocking`, `non-blocking`, `if-minor`.
- Garde le sens et le ton de la note d'origine. Écris dans la langue de l'utilisateur, sauf s'il a noté ses remarques dans une autre ou demande celle de l'équipe. Si une note est ambiguë, relis `excerpt` et le code plutôt que d'inventer.

`verdict` est celui que tu suggères, `verdictReason` dit pourquoi en une phrase ; la page le présélectionne et l'utilisateur peut en changer. `REQUEST_CHANGES` si au moins un commentaire est `blocking`, `APPROVE` s'il n'y a aucun défaut à reprendre (seulement `praise`, `note`, `nitpick`, `thought`), `COMMENT` sinon. Les `instructions` de l'utilisateur priment si elles disent le verdict voulu.

L'utilisateur relit, corrige, garde ou change le verdict et publie depuis la page.

### `published` et `server-stopped`

`published` : donne l'URL de la review à l'utilisateur. La page se ferme et le serveur s'arrête d'eux-mêmes : ne relance ni `wait` ni `stop`. `server-stopped` : dis-le lui ; relancer `start` reprend où il en était.

## Ce que l'accueil propose pour la review de code

Commandes, modèles et niveaux d'effort viennent d'un fichier que le serveur lit, dans cet ordre : `.pr-review.json` à la racine du dépôt (partagé par l'équipe), sinon `~/.config/pr-review/config.json` (propre à la personne), sinon les valeurs de Claude Code (`code-review` et `security-review` ; `fable`, `opus`, `sonnet`, `haiku` ; `low` à `max`).

```json
{
  "commands": [{ "id": "nom-exact-de-la-commande", "hint": "ce qu'elle cherche" }],
  "models": ["nom-du-modèle"],
  "efforts": ["low", "high"]
}
```

Chaque clé est facultative. Tant qu'aucun des deux fichiers n'existe, l'accueil fait choisir ces réglages à l'utilisateur et enregistre le fichier lui-même ; un lien les rouvre ensuite. Tu n'as donc rien à faire : ne devine pas ces listes, ne crée ni ne modifie le fichier de toi-même.
