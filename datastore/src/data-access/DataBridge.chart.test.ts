import { Result } from '@routier/core/results';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { subscriptionAdapter } from '../../../tooling/formal/src/charts/subscriptionAdapter';
import { subscriptionChart } from '../../../tooling/formal/charts/subscription';

describeChart('a live toArray query', subscriptionChart, subscriptionAdapter((store, deliver) =>
    store.rows.subscribe().toArray(result => deliver(result.ok === Result.SUCCESS ? result.data.length : -1))), {
    'loading -DISPOSE-> abandoned -RESOLVE-> disposed': '#79',
});
