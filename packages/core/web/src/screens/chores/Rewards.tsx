// Rewards (design/mocks/rewards.html): each star member's balance, the last seven days, and the rewards they can get.
// Add, bonus/deduct and redeem are dialogs (sheets/RewardSheets.tsx); the recent activity is listed below the cards.
import { useState } from 'preact/hooks';
import type { HouseholdResponse, KidStars, Member, Reward, RewardsResponse, StarLedgerEntry } from '@fd/shared';
import { Avatar, Button, Card, EmptyState, Icon, SectionLabel, Skeleton, personStyle } from '@fd/ui';
import { useLayout } from '../../layout.ts';
import { useQuery } from '../../data.ts';
import { ago } from '../../shell/format.ts';
import { usePageHeader } from '../../shell/header.ts';
import { shortWeekday } from './dates.ts';
import { AddRewardSheet, RedeemSheet, StarsSheet } from './sheets/RewardSheets.tsx';
import styles from './Rewards.module.css';

type Dialog =
  | { kind: 'add' }
  | { kind: 'stars'; kid: Member; balance: number }
  | { kind: 'redeem'; reward: Reward; kid: Member; balance: number };

export default function Rewards() {
  const phone = useLayout() === 'phone';
  const rewards = useQuery<RewardsResponse>('/api/rewards');
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const data = rewards.data.value;
  const members = household.data.value?.members ?? [];
  const close = () => setDialog(null);
  // Phone: back and "Add reward" are the top bar's (the + menu doesn't cover rewards), so no toolbar.
  usePageHeader({ title: 'Rewards', back: '/chores', phoneActions: [{ icon: 'plus', label: 'Add reward', haspopup: 'dialog', onClick: () => setDialog({ kind: 'add' }) }] });

  const toolbar = phone ? null : (
    <div class={styles.toolbar}>
      <Button href="/chores" icon="chevron-left">
        Chores
      </Button>
      <div class={styles.grow} />
      <span class={styles.muted}>Anyone can add rewards or give bonus stars, here or on a phone</span>
      <Button variant="primary" icon="plus" onClick={() => setDialog({ kind: 'add' })}>
        Add reward
      </Button>
    </div>
  );

  if (!data || !household.data.value) {
    return (
      <section class={styles.wrap}>
        {toolbar}
        {rewards.error.value ? (
          <EmptyState icon="gift" title="Couldn't load rewards" action={<Button onClick={() => void rewards.refresh()}>Try again</Button>} />
        ) : (
          <div class={styles.kids}>
            {[0, 1].map((i) => (
              <Card key={i} class={styles.kid}>
                <Skeleton height={64} radius={32} />
                <Skeleton height={120} radius={14} />
              </Card>
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <section class={styles.wrap}>
      {toolbar}
      <div class={styles.kids}>
        {data.kids.map((k) => {
          const member = members.find((m) => m.id === k.profile_id);
          if (!member) return null;
          return (
            <KidCard
              key={k.profile_id}
              kid={k}
              member={member}
              rewards={data.rewards}
              onRedeem={(reward) => setDialog({ kind: 'redeem', reward, kid: member, balance: k.balance })}
              onStars={() => setDialog({ kind: 'stars', kid: member, balance: k.balance })}
            />
          );
        })}
      </div>
      <Activity entries={data.ledger} members={members} />
      {dialog?.kind === 'add' ? <AddRewardSheet kids={members.filter((m) => m.stars)} close={close} /> : null}
      {dialog?.kind === 'stars' ? <StarsSheet kid={dialog.kid} balance={dialog.balance} close={close} /> : null}
      {dialog?.kind === 'redeem' ? (
        <RedeemSheet reward={dialog.reward} kid={dialog.kid} balance={dialog.balance} close={close} />
      ) : null}
    </section>
  );
}

interface KidCardProps {
  kid: KidStars;
  member: Member;
  rewards: Reward[];
  onRedeem: (reward: Reward) => void;
  onStars: () => void;
}

function KidCard({ kid, member, rewards, onRedeem, onStars }: KidCardProps) {
  const last = kid.week.length - 1;
  const mine = rewards.filter((r) => r.profile_ids.length === 0 || r.profile_ids.includes(kid.profile_id));
  return (
    <Card as="section" class={styles.kid} style={personStyle(member.color)}>
      <div class={styles.kh}>
        <Avatar member={member} size="lg" />
        <div class={styles.who}>
          <b>{member.name}</b>
          <small>+{kid.today} stars today</small>
        </div>
        <div class={styles.bal}>
          <b>
            <Icon name="star" />
            {kid.balance}
          </b>
          <small>stars to spend</small>
        </div>
      </div>
      <Button size="sm" class={styles.adjust} onClick={onStars}>
        Bonus or deduct
      </Button>

      <SectionLabel class={styles.wkLabel}>Stars per day · outlined = everything done</SectionLabel>
      <div class={styles.week}>
        {kid.week.map((d, i) => (
          <div key={d.date}>
            <span class={d.complete ? styles.full : i === last ? styles.part : styles.plain}>{d.stars}</span>
            {i === last ? 'Today' : shortWeekday(d.date)}
          </div>
        ))}
      </div>

      {mine.length ? (
        mine.map((r) => {
          const ready = !!r.affordable_by?.includes(kid.profile_id);
          const redeemed = !r.repeatable && !!r.redeemed_by?.includes(kid.profile_id);
          const pct = Math.min(100, Math.round((kid.balance / r.cost) * 100));
          return (
            <div key={r.id} class={`${styles.rw}${ready ? ` ${styles.ready}` : ''}`}>
              <div class={styles.em} aria-hidden="true">
                {r.emoji ?? '🎁'}
              </div>
              <div class={styles.tx}>
                <b>{r.name}</b>
                {redeemed ? <small>Redeemed</small> : ready ? null : (
                  <div class={styles.prog}>
                    <i style={{ width: `${pct}%` }} />
                  </div>
                )}
              </div>
              <span class={styles.cost}>
                <Icon name="star" />
                {r.cost}
                {r.repeatable ? ' · again' : ''}
              </span>
              {ready ? (
                <Button size="sm" class={styles.redeem} onClick={() => onRedeem(r)}>
                  Redeem
                </Button>
              ) : null}
            </div>
          );
        })
      ) : (
        <p class={styles.none}>No rewards for {member.name} yet.</p>
      )}
    </Card>
  );
}

const what = (e: StarLedgerEntry) =>
  e.reason === 'redeem'
    ? `redeemed ${e.label ?? 'a reward'}`
    : e.reason === 'manual'
      ? e.delta < 0
        ? 'had stars taken away'
        : 'got a bonus'
      : `finished ${e.label ?? 'a chore'}`;

function Activity({ entries, members }: { entries: StarLedgerEntry[]; members: Member[] }) {
  return (
    <Card as="section" class={styles.activity}>
      <SectionLabel>Recent activity</SectionLabel>
      {entries.length ? (
        <ul class={styles.list}>
          {entries.slice(0, 12).map((e) => {
            const m = members.find((x) => x.id === e.profile_id);
            return (
              <li key={e.id} class={styles.item}>
                {m ? <Avatar member={m} size="xs" /> : null}
                <span class={styles.what}>
                  <b>{m?.name ?? e.profile_id}</b> {what(e)}
                </span>
                <span class={e.delta < 0 ? styles.minus : styles.plus}>{e.delta > 0 ? `+${e.delta}` : e.delta}</span>
                <small class={styles.when}>{ago(e.at)}</small>
              </li>
            );
          })}
        </ul>
      ) : (
        <p class={styles.none}>No stars yet.</p>
      )}
    </Card>
  );
}
