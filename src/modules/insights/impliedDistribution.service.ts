import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import type { SentimentCoreSnapshot } from './sentimentCore.service.js';

/** Persist every canonical exact-settlement fitted surface at an observation time. */
export async function persistImpliedDistributions(
  snapshot: SentimentCoreSnapshot,
  nowMs: number,
): Promise<number> {
  if (snapshot.spot == null || snapshot.spot <= 0) return 0;

  const data: Prisma.ImpliedDistributionSnapshotCreateManyInput[] = [];
  for (const bucket of snapshot.series ?? snapshot.buckets) {
    const distribution = bucket.distribution;
    if (!distribution || bucket.fit_rmse == null || bucket.coverage == null || !bucket.expires_at) continue;
    const expiresAt = new Date(bucket.expires_at);

    data.push({
      asset: snapshot.asset,
      bucket: bucket.bucket,
      observedAt: new Date(nowMs),
      expiresAt,
      spot: snapshot.spot,
      tauYears: distribution.tau_years,
      params: {
        mu1: distribution.mu1,
        sigma1: distribution.sigma1,
        mu2: distribution.mu2,
        sigma2: distribution.sigma2,
        lambda: distribution.lambda,
      },
      median: distribution.median,
      p05: distribution.p05,
      p25: distribution.p25,
      p75: distribution.p75,
      p95: distribution.p95,
      sigmaMix: distribution.sigma_mix,
      sigmaRefSqrtTau: distribution.sigma_ref_sqrt_tau,
      dispersionGap: bucket.dispersion_gap ?? 0,
      drift: bucket.drift ?? 0,
      skew5: bucket.skew5 ?? 0,
      sentimentScore: bucket.score,
      sentimentLabel: bucket.label,
      conviction: bucket.conviction,
      fitRmse: bucket.fit_rmse,
      nMarkets: bucket.n_markets,
      coverage: bucket.coverage,
      fitDiagnostics: {
        ...(bucket.fit_diagnostics ?? {}),
        estimatorUncertainty: bucket.estimator_uncertainty,
        inputProvenance: bucket.input_provenance,
        spotProvenance: snapshot.spot_provenance ?? null,
      } as unknown as Prisma.InputJsonValue,
      dislocations: bucket.dislocations as unknown as Prisma.InputJsonValue,
      modelVersion: distribution.model_version,
    });
  }

  if (!data.length) return 0;
  const result = await prisma.impliedDistributionSnapshot.createMany({ data, skipDuplicates: true });
  return result.count;
}
