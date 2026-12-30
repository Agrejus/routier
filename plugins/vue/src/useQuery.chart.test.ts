import { effectScope, watch } from 'vue';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { subscriptionAdapter, type LiveRow } from '../../../tooling/formal/src/charts/subscriptionAdapter';
import { subscriptionChart } from '../../../tooling/formal/charts/subscription';
import { useQuery } from './useQuery';

describeChart('useQuery from @routier/vue', subscriptionChart, subscriptionAdapter((store, deliver) => {
    const binding = effectScope();
    const state = binding.run(() => useQuery<LiveRow[]>(callback => store.rows.subscribe().toArray(callback)));

    if (state === undefined) {
        throw new Error('useQuery returned no state');
    }

    watch(state, next => {
        if (next.status !== 'pending') {
            deliver(next.status === 'success' ? next.data.length : -1);
        }
    }, { flush: 'sync' });

    return () => binding.stop();
}));
