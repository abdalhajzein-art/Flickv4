import { useWindowDimensions } from 'react-native';
import { DeviceKind, getDeviceKind } from '@/src/utils/responsive';

/**
 * Reactive device classification that updates on rotation / resize.
 * Phone vs tablet only — the Android TV / Mac Catalyst shells were removed.
 */
export const useDeviceKind = (): DeviceKind => {
  const { width, height } = useWindowDimensions();
  return getDeviceKind({ width, height });
};
