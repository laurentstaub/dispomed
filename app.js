/**
 * @fileoverview Main application server for Dispomed
 *
 * This file sets up an Express.js server that provides API endpoints and page routes
 * for the Dispomed application. It handles database queries, error handling, and
 * rendering views for the frontend.
 *
 * The server provides endpoints for:
 * - Fetching incident data with various filtering options
 * - Retrieving product information
 * - Getting ATC (Anatomical Therapeutic Chemical) classification data
 * - Accessing EMA (European Medicines Agency) incident data
 * - Finding therapeutic substitutions for medications
 *
 * @module app
 * @requires express
 * @requires cors
 * @requires ./library/config.js
 * @requires ./database/connect_db
 */

// noinspection JSUnusedLocalSymbols

import express from "express";
import cors from "cors";
import compression from "compression";
import "./library/config.js";
import { dbQuery, loadSqlFile } from "./database/connect_db.js";
import { classer, CATEGORIES } from "./library/substitution_rules.js";

/**
 * Express application instance
 * @type {import('express').Application}
 */
const app = express();

/**
 * Port number for the server to listen on
 * @type {number}
 */
const PORT = process.env.PORT || 3000;

/**
 * Configure view engine settings
 */
app.set("views", "./views");
app.set("view engine", "pug");

/**
 * Set up middleware
 * - Compress responses (the incident list is ~400 KB of JSON, ~50 KB gzipped)
 * - Serve static files from the 'public' directory
 * - Enable CORS (Cross-Origin Resource Sharing)
 */
app.use(compression());
app.use(express.static("public"));
app.use(cors());

/**
 * Wraps an async route handler so that any rejected promise is forwarded to
 * Express's error-handling middleware via next(). This removes the need for a
 * try/catch block in every route.
 *
 * @param {Function} fn - An async (req, res, next) route handler
 * @returns {Function} A route handler that forwards errors to next()
 */
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Durée de vie des réponses gardées en mémoire. Les données changent une fois
 * par jour (import des incidents) : cinq minutes de retard au plus après un
 * import, contre une requête SQL épargnée à presque chaque visite.
 */
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Garde en mémoire la réponse JSON d'une route GET, par URL complète.
 *
 * Seules les réponses 200 sont gardées. Le nombre d'entrées est plafonné (la
 * plus ancienne sort) pour que les combinaisons de filtres ne fassent pas
 * grossir la mémoire. Le navigateur reçoit la même durée en Cache-Control.
 *
 * @param {number} [max=30] - nombre maximal d'URL gardées pour cette route
 * @returns {import('express').RequestHandler}
 */
function cacheJson(max = 30) {
  const store = new Map();
  return (req, res, next) => {
    const key = req.originalUrl;
    const hit = store.get(key);
    res.set("Cache-Control", `public, max-age=${CACHE_TTL_MS / 1000}`);
    if (hit && hit.expires > Date.now()) {
      return res.type("json").send(hit.body);
    }
    const json = res.json.bind(res);
    res.json = (data) => {
      if (res.statusCode !== 200) {
        res.set("Cache-Control", "no-store");
        return json(data);
      }
      const body = JSON.stringify(data);
      store.delete(key);
      store.set(key, { body, expires: Date.now() + CACHE_TTL_MS });
      if (store.size > max) store.delete(store.keys().next().value);
      return res.type("json").send(body);
    };
    next();
  };
}

/**
 * Route handler for the home page
 *
 * Reads the ATC classes and molecules with an incident in the last 12 months
 * (the default report length) and renders the chart view with both lists.
 *
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>} - Renders the chart view
 */
app.get("/", asyncHandler(async (req, res) => {
  const { rows } = await dbQuery(loadSqlFile('sql/atc_classes/get_atc_classes.sql'), 12);

  const classes = new Map();
  const molecules = new Map();
  for (const row of rows) {
    classes.set(row.atc_code, row.atc_description);
    if (row.molecule_id && row.molecule_name) molecules.set(row.molecule_id, row.molecule_name);
  }

  res.render("chart", {
    ATCClasses: [...classes]
      .map(([code, description]) => ({ code, description }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    molecules: [...molecules]
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    selectedAtcClass: "",
  });
}));

/**
 * Cache de la liste des incidents, hors recherche libre : les combinaisons de
 * filtres (période, classe, molécule, cases) sont en nombre borné, les termes
 * de recherche ne le sont pas.
 */
const cacheListe = cacheJson();
const cacheSansRecherche = (req, res, next) =>
  (req.query.product ? next() : cacheListe(req, res, next));

/**
 * Route handler for the product detail page
 *
 * Fetches the global report date and renders the product detail page
 * with the product ID and global report date.
 *
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {string} req.params.productId - ID of the product to retrieve
 * @returns {Promise<void>} - Renders the product page
 */
app.get("/product/:productId", asyncHandler(async (req, res) => {
  const { productId } = req.params;

  // Fetch the global report date (max calculated_end_date from all incidents)
  const { rows: reportRows } = await dbQuery(loadSqlFile('sql/incidents/get_max_report_date.sql'));
  const reportData = reportRows[0] || {};
  const globalReportDate = reportData.max_report_date;

  res.render('product', { productId, globalReportDate, embed: req.query.embed === '1' });
}));

/**
 * API endpoint for client-side configuration
 *
 * Returns configuration values needed by the client-side application,
 * such as the API base URL.
 *
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @returns {void} - Sends a JSON response with configuration values
 */
app.get("/api/config", (req, res) => {
  res.json({
    API_BASE_URL: process.env.API_BASE_URL || "http://localhost:3000",
    // Adresse de Médipile (fiche d'une spécialité : /product/<CIS>). Absente :
    // la fiche produit ne propose aucun lien, plutôt qu'un lien mort.
    KEVIN_URL: (process.env.KEVIN_URL || "").replace(/\/+$/, "") || null,
  });
});

/**
 * Enriches a list of incidents with a code_cis -> denomination mapping.
 *
 * For each incident, builds an `cis_names` object mapping every CIS code found
 * on the incident to its denomination (or an empty string when unknown). The
 * names are resolved in a single query for all unique codes across the list.
 *
 * @param {Array<Object>} incidents - Incidents, each optionally with `cis_codes`
 * @returns {Promise<void>} - Mutates each incident in place, adding `cis_names`
 */
async function attachCisNames(incidents) {
  const allCisCodes = [...new Set(incidents.flatMap(incident => incident.cis_codes || []))];

  let cisNamesMap = {};
  if (allCisCodes.length > 0) {
    const { rows: cisNamesRows } = await dbQuery(
      loadSqlFile('sql/products/get_cis_names.sql'), [allCisCodes]
    );
    cisNamesRows.forEach(row => {
      cisNamesMap[row.code_cis] = row.denomination_medicament;
    });
  }

  incidents.forEach(incident => {
    incident.cis_names = {};
    (incident.cis_codes || []).forEach(code => {
      incident.cis_names[code] = cisNamesMap[code] || '';
    });
  });
}

/**
 * API endpoint for fetching incidents with filtering options
 *
 * Retrieves incident data based on various query parameters for filtering.
 * Also fetches and associates CIS (drug identification) codes with their names.
 *
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {string} req.query.monthsToShow - Number of months of data to retrieve
 * @param {string} [req.query.product] - Optional product name filter
 * @param {string} [req.query.atcClass] - Optional ATC class code filter
 * @param {string} [req.query.molecule] - Optional molecule ID filter (can be comma-separated)
 * @param {string} [req.query.vaccinesOnly] - If 'true', filters for vaccines only (ATC code J07)
 * @param {string} [req.query.essentialsOnly] - If 'true', keeps only DGS essential medicines
 * @returns {Promise<void>} - Sends a JSON response with incident data
 */
app.get("/api/incidents", cacheSansRecherche, asyncHandler(async (req, res) => {
  const { monthsToShow, product, atcClass, molecule } = req.query;

  let query = loadSqlFile('sql/incidents/get_incidents.sql');
  const params = [monthsToShow];
  let paramIndex = 2;
  let additionalFilters = '';

  if (product) {
    additionalFilters += ` AND (p.name ILIKE $${paramIndex} OR m.name ILIKE $${paramIndex})`;
    params.push(`%${product}%`);
    paramIndex++;
  }

  if (req.query.vaccinesOnly === 'true') {
    additionalFilters += ` AND p.atc_code LIKE 'J07%'`;
  }

  if (req.query.essentialsOnly === 'true') {
    additionalFilters += ` AND p.essentiel = true`;
  }

  if (atcClass) {
    additionalFilters += ` AND ca.code = $${paramIndex}`;
    params.push(atcClass);
    paramIndex++;
  }

  if (molecule) {
    // Handle comma-separated molecule IDs
    if (molecule.includes(',')) {
      const moleculeIds = molecule.split(',').map(id => id.trim());
      additionalFilters += ` AND m.id = ANY($${paramIndex}::int[])`;
      params.push(moleculeIds);
    } else {
      additionalFilters += ` AND m.id = $${paramIndex}`;
      params.push(molecule);
    }
    paramIndex++;
  }

  // Replace the placeholder with the additional filters
  query = query.replace('/* ADDITIONAL_FILTERS */', additionalFilters);

  const result = await dbQuery(query, ...params);
  const incidents = result.rows;

  await attachCisNames(incidents);

  res.json(incidents);
}));

/**
 * API endpoint for searching products without time filter
 *
 * Searches for products across the entire database without time constraints
 * Returns product information including whether they're in the current filter range
 *
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {string} req.query.searchTerm - Search term for product/molecule name
 * @param {string} req.query.monthsToShow - Current filter months to determine if results are in range
 * @returns {Promise<void>} - Sends a JSON response with search results
 */
app.get("/api/search", asyncHandler(async (req, res) => {
  const { searchTerm, monthsToShow = 12 } = req.query;

  if (!searchTerm || searchTerm.length < 2) {
    return res.json([]);
  }

  // Query for all matching products without time filter
  const searchQuery = `
    WITH max_date AS (
      SELECT MAX(calculated_end_date) AS max_date FROM incidents
    ),
    search_results AS (
      SELECT DISTINCT
        p.id AS product_id,
        p.name AS product,
        p.accented_name AS accented_product,
        MAX(i.calculated_end_date) AS latest_end_date,
        MAX(i.start_date) AS latest_start_date,
        STRING_AGG(DISTINCT i.status, ', ' ORDER BY i.status) AS statuses,
        bool_or(i.status = 'Arret' AND i.end_date IS NULL) AS is_discontinued,
        bool_or(i.calculated_end_date >= (md.max_date - INTERVAL '1 month' * $2)) AS in_current_filter
      FROM produits p
      LEFT JOIN incidents i ON p.id = i.product_id
      LEFT JOIN produits_molecules pm ON p.id = pm.produit_id
      LEFT JOIN molecules m ON pm.molecule_id = m.id
      CROSS JOIN max_date md
      WHERE (p.name ILIKE $1 OR p.accented_name ILIKE $1 OR m.name ILIKE $1)
      GROUP BY p.id, p.name, p.accented_name
    ),
    with_current_status AS (
      SELECT *,
        CASE
          WHEN is_discontinued THEN 'Arret'
          WHEN statuses LIKE '%Rupture%' AND in_current_filter THEN 'Rupture'
          WHEN statuses LIKE '%Tension%' AND in_current_filter THEN 'Tension'
          ELSE 'Disponible'
        END AS current_status
      FROM search_results
    )
    SELECT * FROM with_current_status
    ORDER BY
      in_current_filter DESC,
      is_discontinued ASC,
      product ASC
    LIMIT 20
  `;

  const { rows } = await dbQuery(searchQuery, `%${searchTerm}%`, monthsToShow);
  res.json(rows);
}));

/**
 * API endpoint for fetching therapeutic substitutions for a medication
 *
 * Retrieves potential therapeutic substitutions for a given medication
 * identified by its CIS code. Returns both substitutions where the
 * medication is the source and where it is the target.
 */
app.get('/api/substitutions/:code_cis', asyncHandler(async (req, res) => {
  const { code_cis } = req.params;

  const query = `
    SELECT
      s.code_cis_origine,
      s.denomination_origine,
      s.code_cis_cible,
      s.denomination_cible,
      s.score_similarite,
      s.type_equivalence,
      s.raison
    FROM substitution.equivalences_therapeutiques s
    WHERE s.code_cis_origine::TEXT = $1 OR s.code_cis_cible::TEXT = $1
    ORDER BY s.score_similarite DESC;
  `;

  const result = await dbQuery(query, code_cis);
  res.json(result.rows);
}));

/**
 * API endpoint : substituts officiels d'un produit et leur disponibilité.
 *
 * Membres du/des groupe(s) générique(s) BDPM du produit (substitution de droit),
 * chacun avec son statut du jour. Aucun score algorithmique : que du réglementaire.
 *
 * @param {string} req.params.productId - produits.id
 * @returns {Promise<void>} - JSON : une ligne par spécialité du groupe
 */
app.get('/api/substitutes/:productId', asyncHandler(async (req, res) => {
  const query = loadSqlFile('sql/substitutions/get_generic_group_availability.sql');
  const result = await dbQuery(query, req.params.productId);
  res.json(result.rows);
}));

/**
 * API endpoint : options de substitution d'un produit, classées par ACTION.
 *
 * La base rassemble les candidats (même sous-classe ATC, commercialisés) et
 * leur disponibilité ; la classification est faite ici par le moteur de règles,
 * qui est testable sans base. La sortie est groupée par ce que le pharmacien
 * DOIT FAIRE — délivrer, adapter, appeler le prescripteur, ne pas substituer —
 * et non par un score, qui ne se justifie pas au comptoir.
 *
 * @param {string} req.params.productId - produits.id
 * @returns {Promise<void>} - JSON : [{ categorie, action, detail, options[] }]
 */
app.get('/api/substitution-options/:productId', asyncHandler(async (req, res) => {
  const query = loadSqlFile('sql/substitutions/get_substitution_candidates.sql');
  const { rows } = await dbQuery(query, req.params.productId);
  if (!rows.length) return res.json({ reference: null, groupes: [] });

  const decoupe = v => (v || '').split(' + ').map(x => x.trim()).filter(Boolean);
  const reference = {
    atc5: rows[0].ref_atc5,
    denomination: rows[0].ref_denomination,
    forme: rows[0].ref_forme,
    voies: rows[0].ref_voies,
    dosage: rows[0].ref_dosage,
    substances: decoupe(rows[0].ref_substances),
  };

  const parCategorie = new Map();
  for (const r of rows) {
    const verdict = classer(reference, {
      atc5: r.atc5, substances: decoupe(r.substances), forme: r.forme, voies: r.voies,
      dosage: r.dosage, code_cis: r.code_cis, denomination: r.denomination,
      meme_groupe_generique: r.meme_groupe_generique, statut: r.statut,
    });
    if (!verdict) continue;                       // hors périmètre : on ne propose rien
    if (!parCategorie.has(verdict.categorie)) parCategorie.set(verdict.categorie, []);
    parCategorie.get(verdict.categorie).push({
      code_cis: r.code_cis, denomination: r.denomination, titulaires: r.titulaires,
      forme: r.forme, dosage: r.dosage, statut: r.statut, product_id: r.product_id,
      substances: r.substances, atc5: r.atc5,
      motif: verdict.motif, tri: verdict.tri,
    });
  }

  // Tri interne : disponibles d'abord, puis la clé de tri du moteur (même forme,
  // rapport de dosage simple). Jamais exposée — c'est de l'ordonnancement.
  const rangStatut = s => (s === 'Aucun signalement' ? 0 : s === 'Tension' ? 1 : 2);

  /**
   * Résumés par catégorie — question de GRAIN, pas de présentation.
   *
   * Au niveau CIS, « même sous-classe ATC » compte des spécialités : 74 lignes
   * pour l'héparine, 126 pour le zonisamide. Or on n'appelle pas un prescripteur
   * pour proposer une spécialité, on lui propose une MOLÉCULE. De même, « 62
   * écartées pour voie différente » informe, soixante-deux lignes non.
   */
  const resumeParMolecule = options => {
    const m = new Map();
    for (const o of options) {
      const cle = o.substances || o.atc5 || o.denomination;
      if (!m.has(cle)) m.set(cle, { molecule: cle, atc5: o.atc5, specialites: 0, disponibles: 0, exemples: [] });
      const e = m.get(cle);
      e.specialites++;
      if (o.statut === 'Aucun signalement') e.disponibles++;
      if (e.exemples.length < 3) e.exemples.push(o.denomination);
    }
    return [...m.values()].sort((a, b) => b.disponibles - a.disponibles || b.specialites - a.specialites);
  };
  const resumeParMotif = options => {
    const m = new Map();
    for (const o of options) m.set(o.motif, (m.get(o.motif) || 0) + 1);
    return [...m.entries()].map(([motif, nombre]) => ({ motif, nombre }))
      .sort((a, b) => b.nombre - a.nombre);
  };

  const groupes = [...parCategorie.entries()]
    .map(([categorie, options]) => {
      const triees = options
        .sort((a, b) => rangStatut(a.statut) - rangStatut(b.statut) || a.tri - b.tri
          || a.denomination.localeCompare(b.denomination));
      return {
        categorie,
        action: CATEGORIES[categorie].action,
        detail: CATEGORIES[categorie].detail,
        rang: CATEGORIES[categorie].rang,
        disponibles: options.filter(o => o.statut === 'Aucun signalement').length,
        // Les catégories 3 et 4 se lisent par leur résumé ; le détail reste
        // disponible pour qui veut déplier, mais n'est jamais le premier écran.
        resume: categorie === 'ALTERNATIVE_CLASSE' ? resumeParMolecule(triees)
          : categorie === 'BLOQUE' ? resumeParMotif(triees)
            : null,
        options: triees.map(({ tri, ...reste }) => reste),
      };
    })
    .sort((a, b) => a.rang - b.rang);

  res.json({ reference, groupes });
}));

/**
 * API endpoint : décompte des substituts officiels pour tous les produits.
 *
 * Une seule requête, préchargée par la liste principale (aperçu au survol) —
 * plutôt qu'un appel par ligne.
 *
 * @returns {Promise<void>} - JSON : [{ product_id, total, dispo }]
 */
app.get('/api/substitutes-counts', cacheJson(), asyncHandler(async (req, res) => {
  const query = loadSqlFile('sql/substitutions/get_substitute_counts.sql');
  const result = await dbQuery(query);
  res.json(result.rows);
}));

/**
 * API endpoint for fetching ATC (Anatomical Therapeutic Chemical) classes
 *
 * Retrieves ATC classification data for medications based on the specified
 * time period.
 * @returns {Promise<void>} - Sends a JSON response with ATC classes data
 */
app.get("/api/incidents/ATCClasses", cacheJson(), asyncHandler(async (req, res) => {
  const { monthsToShow } = req.query;

  const query = loadSqlFile('sql/atc_classes/get_atc_classes.sql');
  const result = await dbQuery(query, monthsToShow);
  res.json(result.rows);
}));

/**
 * API endpoint for fetching incidents related to a specific product
 *
 * Retrieves all incidents associated with a product identified by its ID.
 * Also fetches and associates CIS (drug identification) codes with their names.
 *
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {string} req.params.productId - ID of the product to retrieve incidents for
 * @returns {Promise<void>} - Sends a JSON response with incident data
 */
app.get("/api/incidents/product/:productId", asyncHandler(async (req, res) => {
  const { productId } = req.params;

  const query = loadSqlFile('sql/incidents/get_incidents_by_product_id.sql');
  const params = [productId];

  const result = await dbQuery(query, ...params);
  const incidents = result.rows;

  await attachCisNames(incidents);

  res.json(incidents);
}));

/**
 * API endpoint for fetching EMA (European Medicines Agency) incidents
 *
 * Retrieves incidents from the EMA database that are associated with
 * the specified CIS codes. Includes details and French translations.
 */
app.get('/api/ema-incidents', asyncHandler(async (req, res) => {
  const { cis_codes } = req.query;
  if (!cis_codes) {
    return res.status(400).json({ error: 'cis_codes query param required' });
  }
  const codes = cis_codes.split(',').map(code => code.trim());

  // Find all EMA incidents that have any of the given CIS codes, with details and French translations
  const query = loadSqlFile('sql/ema/get_incidents_by_cis.sql');
  const { rows } = await dbQuery(query, [codes]);
  res.json(rows);
}));

/**
 * API endpoint for the available sales year range.
 *
 * Returns the min/max year present in public.product_sales, so the UI can show
 * the real data span dynamically (rather than a hardcoded range).
 */
app.get('/api/sales-years', cacheJson(), asyncHandler(async (req, res) => {
  const { rows } = await dbQuery(loadSqlFile('sql/products/get_sales_year_range.sql'));
  res.json(rows[0] || { min_year: null, max_year: null });
}));

/**
 * API endpoint for fetching sales data by CIS codes
 *
 * Retrieves sales data for each CIP13 per year (2021-2024) associated with
 * the specified CIS codes.
 */
app.get('/api/sales-by-cis', asyncHandler(async (req, res) => {
  const { cis_codes } = req.query;
  if (!cis_codes) {
    return res.status(400).json({ error: 'cis_codes query param required' });
  }
  const codes = cis_codes.split(',').map(code => code.trim());

  // Find sales data for the given CIS codes
  const query = loadSqlFile('sql/products/get_sales_by_cis_codes.sql');
  const { rows } = await dbQuery(query, [codes]);
  res.json(rows);
}));

/**
 * API endpoint for the ANSM availability details (linked pages) by CIS codes.
 *
 * Reads the public.ansm_info cache table (populated by the incident_scraper
 * step 05_fetch_ansm_details.js). Returns [] when the table does not exist yet
 * so the product page degrades gracefully.
 */
/**
 * CIS codes with an ONGOING EMA incident. Preloaded by the main page to flag
 * products with a European-level shortage (🇪🇺 marker). Returns [] when the
 * schema is absent so the page degrades gracefully.
 */
app.get('/api/ema-active-cis', cacheJson(), asyncHandler(async (req, res) => {
  try {
    const { rows } = await dbQuery(loadSqlFile('sql/ema/get_active_ema_cis.sql'));
    res.json(rows.map(r => r.cis_code));
  } catch (err) {
    if (err && /incidents_ema|does not exist|n'existe pas/i.test(err.message || '')) {
      return res.json([]);
    }
    throw err;
  }
}));

/**
 * All ANSM availability details at once (small cache table). Used by the main
 * page to enrich the product tooltip without per-hover fetches.
 */
app.get('/api/ansm-info/all', cacheJson(), asyncHandler(async (req, res) => {
  try {
    const { rows } = await dbQuery(loadSqlFile('sql/products/get_ansm_info_all.sql'));
    res.json(rows);
  } catch (err) {
    if (err && /ansm_info.*does not exist|relation .* n'existe pas/i.test(err.message || '')) {
      return res.json([]);
    }
    throw err;
  }
}));

app.get('/api/ansm-info', asyncHandler(async (req, res) => {
  const { cis_codes } = req.query;
  if (!cis_codes) {
    return res.status(400).json({ error: 'cis_codes query param required' });
  }
  const codes = cis_codes.split(',').map(code => code.trim());
  try {
    const query = loadSqlFile('sql/products/get_ansm_info_by_cis_codes.sql');
    const { rows } = await dbQuery(query, [codes]);
    res.json(rows);
  } catch (err) {
    if (err && /ansm_info.*does not exist|relation .* n'existe pas/i.test(err.message || '')) {
      return res.json([]);   // cache pas encore chargé : pas de carte, pas d'erreur
    }
    throw err;
  }
}));

/**
 * Route handler for the substitutions page
 *
 * Renders a page showing therapeutic substitutions for a medication
 * identified by its CIS code. Fetches the medication name to display
 * alongside the substitution information.
 */
app.get("/substitutions/:cis_code", asyncHandler(async (req, res) => {
  const { cis_code } = req.params;
  // We need to fetch the name for this CIS code to display it.
  const { rows } = await dbQuery(
    loadSqlFile('sql/products/get_denomination_by_cis.sql'), [cis_code]
  );
  const denomination = rows.length > 0 ? rows[0].denomination_medicament : cis_code;

  res.render('substitutions', {
    cis_code: cis_code,
    denomination: denomination
  });
}));

/**
 * HTML shown when the database has not been set up. Reused by the error handler
 * for page (non-API) routes.
 * @type {string}
 */
const DB_SETUP_HTML = `
  <h1>Database Setup Required</h1>
  <p>The application database has not been set up correctly.</p>
  <h2>Please follow these steps:</h2>
  <ol>
    <li>Create the database: <code>createdb dispomed</code></li>
    <li>Create a .env file with: <code>DATABASE_URL=postgres://localhost:5432/dispomed</code></li>
    <li>Initialize the database schema: <code>npm run init-db</code></li>
  </ol>
  <p>For more details, please refer to the README.md file.</p>
`;

/**
 * JSON payload shown when the database has not been set up. Reused by the error
 * handler for API routes.
 * @type {{error: string, message: string}}
 */
const DB_SETUP_JSON = {
  error: "Database Setup Required",
  message: "The application database has not been set up correctly. Please follow these steps:\n1. Create the database: createdb dispomed\n2. Create a .env file with: DATABASE_URL=postgres://localhost:5432/dispomed\n3. Initialize the database schema: npm run init-db\nFor more details, please refer to the README.md file.",
};

/**
 * Determines whether an error indicates that the target database does not exist.
 *
 * @param {Error & {code?: string}} error - The error thrown by a query/connection
 * @returns {boolean} True if this is a "database does not exist" setup error
 */
function isDbSetupError(error) {
  return error.code === '3D000' ||
    (error.message && error.message.includes("database") && error.message.includes("does not exist"));
}

/**
 * 404 handler for unmatched routes.
 * Returns JSON for API routes and renders the 404 view for page routes.
 */
app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.status(404).render('404', { title: 'Page introuvable' });
});

/**
 * Centralized error-handling middleware.
 *
 * Replaces the per-route try/catch blocks that previously duplicated the same
 * database-setup messaging across every handler. API routes receive JSON;
 * page routes receive HTML / the error view.
 *
 * @param {Error & {code?: string}} err - The error forwarded via next()
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`Error on ${req.method} ${req.originalUrl}:`, err);

  const wantsJson = req.path.startsWith('/api');
  res.status(500);

  if (isDbSetupError(err)) {
    return wantsJson ? res.json(DB_SETUP_JSON) : res.send(DB_SETUP_HTML);
  }

  if (wantsJson) {
    return res.json({ error: "Internal server error" });
  }

  res.render('error', { title: 'Erreur', error: { message: "Une erreur est survenue lors du chargement de la page." } });
});

/**
 * Start the Express server and listen for incoming connections
 *
 * @listens {number} PORT - The port number to listen on
 * @returns {import('http').Server} - The HTTP server instance
 */
const server = app.listen(PORT, () =>
  console.log(`Server running on http://localhost:${PORT}`),
);

// Graceful shutdown
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

async function shutdown() {
  console.log('Received shutdown signal, closing connections...');

  server.close(() => {
    console.log('HTTP server closed');
  });

  // Close database connection pool
  const { closePool } = await import('./database/connect_db.js');
  await closePool();
  console.log('Database connection pool closed');

  process.exit(0);
}
