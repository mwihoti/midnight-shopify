import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import Link from 'next/link';

import { NotImplementedBadge } from '@/components/labels';
import { arrivesIn, getMilestone, type MilestoneId } from '@/lib/milestones';

export interface MilestonePlaceholderProps {
  /** Route title, e.g. "Register". */
  title: string;
  /** Plan milestone that implements this route. */
  milestone: MilestoneId;
  /** One sentence on what the route will do. */
  description: string;
  /** What the milestone acceptance gate requires here (plan section 8). */
  planned: readonly string[];
}

/**
 * Honest static placeholder for routes that exist in plan section 5 but are out of M0 scope.
 * No forms, no auth, no data access: there is nothing here to attack or to mistake for a feature.
 */
export function MilestonePlaceholder({
  title,
  milestone,
  description,
  planned,
}: MilestonePlaceholderProps) {
  const m = getMilestone(milestone);
  return (
    <section className="mx-auto max-w-page px-gutter py-16">
      <Card className="mx-auto max-w-2xl shadow-lift">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle as="h1" className="text-2xl">
              {title}
            </CardTitle>
            <NotImplementedBadge milestone={m.id} />
          </div>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <Alert variant="info">
            <AlertTitle>Not live yet</AlertTitle>
            <AlertDescription>
              <p>
                {m.name} {arrivesIn(milestone)}.
              </p>
              <p>{m.summary}</p>
            </AlertDescription>
          </Alert>
          <div>
            <h2 className="mb-2 text-sm font-medium">What will live here</h2>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {planned.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <Button asChild variant="outline">
            <Link href="/">Back to the landing page</Link>
          </Button>
        </CardContent>
      </Card>
    </section>
  );
}
