import { describeJoinContract } from '@routier/test-utils';
import { uuidv4 } from '@routier/core';
import { BrowserStoragePlugin } from '../BrowserStoragePlugin';
import { MapStorage } from './mapStorage';

describeJoinContract('browser-storage', () => new BrowserStoragePlugin(`join-${uuidv4()}`, new MapStorage()));
