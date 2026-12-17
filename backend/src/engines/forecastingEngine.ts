import { DbInstance } from '../db/schema.ts';
import { createNotification } from './notificationEngine.ts';
import { DigitalTwinEngine } from './digitalTwinEngine.ts';

export interface ResourceForecastOutput {
  resourceId: number;
  resourceName: string;
  unit: string;
  category: string;
  isBloodProduct: boolean;
  dataPointsUsed: number;
  minRequiredDays: number;
  sufficientData: boolean;
  isSyntheticSource: boolean;
  modelName: string;
  maeScore: number;
  currentUsableStock: number;
  safetyStock: number;
  horizons: Array<{
    horizonHours: 24 | 48 | 72;
    predictedDemand: number;
    uncertaintyLow: number;
    uncertaintyHigh: number;
    stockoutRisk: 'low' | 'moderate' | 'high' | 'critical';
    projectedGap: number;
  }>;
  preventiveRecommendation: {
    recommended: boolean;
    suggestedQuantity: number;
    urgency: 'low' | 'medium' | 'high' | 'critical';
    reason: string;
  };
  historySeries: Array<{ date: string; quantityUsed: number; isSynthetic: boolean }>;
}

function holtForecast(values: number[], horizonDays: number): { forecastSum: number; dailyPreds: number[]; mae: number; residStd: number } {
  const n = values.length;
  const alpha = 0.35;
  const beta = 0.15;

  let level = values[0];
  let trend = n > 1 ? values[1] - values[0] : 0;
  const fitted: number[] = [level];

  for (let i = 1; i < n; i++) {
    const prevLevel = level;
    const prevTrend = trend;
    const oneStep = Math.max(0, prevLevel + prevTrend);
    fitted.push(oneStep);
    level = alpha * values[i] + (1 - alpha) * (prevLevel + prevTrend);
    trend = beta * (level - prevLevel) + (1 - beta) * prevTrend;
  }

  // Chronological holdout evaluation (last 30% of points)
  const splitIdx = Math.max(7, Math.floor(n * 0.7));
  const holdoutErrors: number[] = [];
  for (let i = splitIdx; i < n; i++) {
    holdoutErrors.push(Math.abs(values[i] - fitted[i]));
  }
  const mae = holdoutErrors.length
    ? holdoutErrors.reduce((a, b) => a + b, 0) / holdoutErrors.length
    : 0;
  const variance = holdoutErrors.length
    ? holdoutErrors.reduce((a, e) => a + e * e, 0) / holdoutErrors.length
    : Math.max(1, level * 0.15);
  const residStd = Math.max(0.5, Math.sqrt(variance));

  const dailyPreds: number[] = [];
  for (let h = 1; h <= horizonDays; h++) {
    dailyPreds.push(Math.max(0.5, level + h * trend * 0.6));
  }
  const forecastSum = dailyPreds.reduce((a, b) => a + b, 0);
  return { forecastSum, dailyPreds, mae, residStd };
}

export class ForecastingEngine {
  constructor(private db: DbInstance, private twinEngine?: DigitalTwinEngine) {}

  public getConsentState(organizationId: number) {
    let row = this.db
      .prepare(`SELECT * FROM forecasting_consents WHERE organization_id = ?`)
      .get(organizationId) as
      | {
          id: number;
          organization_id: number;
          consented: number;
          consented_at: string | null;
          withdrawn_at: string | null;
          min_history_days_required: number;
          notes: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      this.db
        .prepare(`INSERT INTO forecasting_consents (organization_id, consented) VALUES (?, 0)`)
        .run(organizationId);
      row = this.db
        .prepare(`SELECT * FROM forecasting_consents WHERE organization_id = ?`)
        .get(organizationId) as NonNullable<typeof row>;
    }
    return row;
  }

  public setConsent(organizationId: number, consented: boolean, notes?: string) {
    const existing = this.getConsentState(organizationId);
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE forecasting_consents
        SET consented = ?,
            consented_at = CASE WHEN ? = 1 THEN ? ELSE consented_at END,
            withdrawn_at = CASE WHEN ? = 0 THEN ? ELSE withdrawn_at END,
            notes = COALESCE(?, notes),
            updated_at = ?
        WHERE organization_id = ?
      `)
      .run(
        consented ? 1 : 0,
        consented ? 1 : 0,
        now,
        consented ? 1 : 0,
        now,
        notes ?? existing.notes,
        now,
        organizationId
      );

    if (!consented) {
      // Immediately clear active forecast results when consent is withdrawn
      this.db.prepare(`DELETE FROM forecast_results WHERE organization_id = ?`).run(organizationId);
    }

    if (this.twinEngine) {
      this.twinEngine.emitEvent({
        eventKey: `consent:${organizationId}:${Date.now()}`,
        eventType: consented ? 'forecasting:consented' : 'forecasting:withdrawn',
        sourceEngine: 'forecasting_engine',
        entityType: 'organization',
        entityId: organizationId,
        payload: { organizationId, consented },
        dataSource: 'reported',
      });
    }

    return this.getConsentState(organizationId);
  }

  public generateForecastsForOrganization(organizationId: number): {
    consented: boolean;
    message?: string;
    forecasts: ResourceForecastOutput[];
  } {
    const consent = this.getConsentState(organizationId);
    if (consent.consented !== 1) {
      return {
        consented: false,
        message: 'Forecasting is disabled. Explicit hospital consent is required before analyzing local historical consumption.',
        forecasts: [],
      };
    }

    const minDays = consent.min_history_days_required || 14;

    // Fetch strictly this hospital's own historical consumption grouped by resource
    const resourcesWithHistory = this.db
      .prepare(`
        SELECT DISTINCT r.id, r.name, r.unit, r.category, r.is_blood_product
        FROM historical_consumption hc
        JOIN resource_catalog r ON r.id = hc.resource_id
        WHERE hc.organization_id = ?
        ORDER BY r.name ASC
      `)
      .all(organizationId) as Array<{
      id: number;
      name: string;
      unit: string;
      category: string;
      is_blood_product: number;
    }>;

    const results: ResourceForecastOutput[] = [];

    const insertForecastStmt = this.db.prepare(`
      INSERT INTO forecast_results (
        organization_id, resource_id, horizon_hours, predicted_demand,
        uncertainty_low, uncertainty_high, model_name, mae_score,
        data_points_used, is_synthetic_source, stockout_risk
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.prepare(`DELETE FROM forecast_results WHERE organization_id = ?`).run(organizationId);

    for (const res of resourcesWithHistory) {
      const history = this.db
        .prepare(`
          SELECT usage_date, quantity_used, is_synthetic
          FROM historical_consumption
          WHERE organization_id = ? AND resource_id = ?
          ORDER BY usage_date ASC
        `)
        .all(organizationId, res.id) as Array<{
        usage_date: string;
        quantity_used: number;
        is_synthetic: number;
      }>;

      const invAgg = this.db
        .prepare(`
          SELECT COALESCE(SUM(available_quantity), 0) as total_avail,
                 COALESCE(SUM(safety_stock), 0) as total_safety
          FROM inventory_batches
          WHERE organization_id = ? AND resource_id = ? AND date(expiry_date) >= date('now')
        `)
        .get(organizationId, res.id) as { total_avail: number; total_safety: number };

      const currentUsableStock = invAgg?.total_avail || 0;
      const safetyStock = invAgg?.total_safety || 0;
      const isSyntheticSource = history.some((h) => h.is_synthetic === 1);

      if (history.length < minDays) {
        // Strictly refuse to fabricate predictions when data is insufficient
        results.push({
          resourceId: res.id,
          resourceName: res.name,
          unit: res.unit,
          category: res.category,
          isBloodProduct: res.is_blood_product === 1,
          dataPointsUsed: history.length,
          minRequiredDays: minDays,
          sufficientData: false,
          isSyntheticSource,
          modelName: 'Insufficient Data (No Prediction Generated)',
          maeScore: 0,
          currentUsableStock,
          safetyStock,
          horizons: [],
          preventiveRecommendation: {
            recommended: false,
            suggestedQuantity: 0,
            urgency: 'low',
            reason: `Requires at least ${minDays} chronological days of hospital-specific consumption records (currently ${history.length} days).`,
          },
          historySeries: history.map((h) => ({
            date: h.usage_date,
            quantityUsed: h.quantity_used,
            isSynthetic: h.is_synthetic === 1,
          })),
        });
        continue;
      }

      const values = history.map((h) => h.quantity_used);
      const { dailyPreds, mae, residStd } = holtForecast(values, 3);
      const modelName = 'Holt Linear Trend (Chronological 70/30 Holdout)';

      const horizons: ResourceForecastOutput['horizons'] = [];
      for (const horizonDays of [1, 2, 3] as const) {
        const horizonHours = (horizonDays * 24) as 24 | 48 | 72;
        const predSum = Math.round(dailyPreds.slice(0, horizonDays).reduce((a, b) => a + b, 0) * 10) / 10;
        const margin = Math.round(1.64 * residStd * Math.sqrt(horizonDays) * 10) / 10;
        const low = Math.max(0, Math.round((predSum - margin) * 10) / 10);
        const high = Math.round((predSum + margin) * 10) / 10;

        const netAfterDemand = currentUsableStock - predSum;
        let risk: 'low' | 'moderate' | 'high' | 'critical' = 'low';
        if (netAfterDemand <= 0) {
          risk = 'critical';
        } else if (netAfterDemand < safetyStock * 0.6) {
          risk = 'high';
        } else if (netAfterDemand < safetyStock) {
          risk = 'moderate';
        }

        const projectedGap = Math.max(0, Math.ceil(predSum + safetyStock - currentUsableStock));

        horizons.push({
          horizonHours,
          predictedDemand: predSum,
          uncertaintyLow: low,
          uncertaintyHigh: high,
          stockoutRisk: risk,
          projectedGap,
        });

        insertForecastStmt.run(
          organizationId,
          res.id,
          horizonHours,
          predSum,
          low,
          high,
          modelName,
          Math.round(mae * 100) / 100,
          history.length,
          isSyntheticSource ? 1 : 0,
          risk
        );
      }

      const h72 = horizons[2];
      const recommended = h72.stockoutRisk === 'critical' || h72.stockoutRisk === 'high' || h72.projectedGap > 0;
      const urgency =
        horizons[0].stockoutRisk === 'critical'
          ? 'critical'
          : h72.stockoutRisk === 'critical' || h72.stockoutRisk === 'high'
          ? 'high'
          : h72.stockoutRisk === 'moderate'
          ? 'medium'
          : 'low';

      if (recommended && (urgency === 'critical' || urgency === 'high')) {
        const title = `Predicted Shortage Risk: ${res.name}`;
        const exists = this.db
          .prepare(`SELECT id FROM notifications WHERE organization_id = ? AND title = ? AND is_read = 0`)
          .get(organizationId, title);
        if (!exists) {
          createNotification(this.db, {
            organizationId,
            category: 'forecast_shortage',
            severity: urgency === 'critical' ? 'critical' : 'warning',
            title,
            message: `72h predicted demand (${h72.predictedDemand} ${res.unit}) exceeds safe usable buffer. Recommended preventive request: ${h72.projectedGap} ${res.unit}.`,
            linkPath: '/forecasting',
          });
        }
      }

      results.push({
        resourceId: res.id,
        resourceName: res.name,
        unit: res.unit,
        category: res.category,
        isBloodProduct: res.is_blood_product === 1,
        dataPointsUsed: history.length,
        minRequiredDays: minDays,
        sufficientData: true,
        isSyntheticSource,
        modelName,
        maeScore: Math.round(mae * 100) / 100,
        currentUsableStock,
        safetyStock,
        horizons,
        preventiveRecommendation: {
          recommended,
          suggestedQuantity: h72.projectedGap,
          urgency,
          reason: recommended
            ? `Predicted 72h demand (${h72.predictedDemand} ${res.unit}) plus safety buffer (${safetyStock}) exceeds usable stock (${currentUsableStock}).`
            : `Current usable stock (${currentUsableStock} ${res.unit}) safely covers 72h forecast (${h72.predictedDemand} ${res.unit}).`,
        },
        historySeries: history.map((h) => ({
          date: h.usage_date,
          quantityUsed: h.quantity_used,
          isSynthetic: h.is_synthetic === 1,
        })),
      });
    }

    if (this.twinEngine) {
      this.twinEngine.emitEvent({
        eventKey: `forecast:${organizationId}:${Date.now()}`,
        eventType: 'forecast:updated',
        sourceEngine: 'forecasting_engine',
        entityType: 'organization',
        entityId: organizationId,
        payload: { organizationId, resourceCount: results.filter((r) => r.sufficientData).length },
        dataSource: 'predicted',
      });
    }

    return { consented: true, forecasts: results };
  }
}
