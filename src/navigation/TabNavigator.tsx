import {
  BottomTabBar,
  createBottomTabNavigator,
} from '@react-navigation/bottom-tabs';
import { PartySessionBar } from '@/src/components/party/PartySessionBar';
import {
  Download as DownloadIcon,
  Home as HomeIcon,
  Search as SearchIcon,
  Settings as SettingsIcon,
  SquarePlay as YoutubeIcon,
  Tv as TvIcon,
  Users as RoomsIcon,
} from 'lucide-react-native';
import { HomeScreen } from '@/src/screens/HomeScreen';
import { SearchScreen } from '@/src/screens/SearchScreen';
import { SettingsScreen } from '@/src/screens/SettingsScreen';
import { DownloadsScreen } from '@/src/screens/DownloadsScreen';
import { RoomsScreen } from '@/src/screens/RoomsScreen';
import { YouTubeScreen } from '@/src/screens/YouTubeScreen';
import { LiveTVScreen } from '@/src/screens/LiveTVScreen';
import { useLanguage } from '@/src/i18n';

export type MainTabParamList = {
  Home: undefined;
  Search: undefined;
  YouTube: undefined;
  LiveTV: undefined;
  Rooms: undefined;
  Downloads: undefined;
  Settings: undefined;
};

const Tab = createBottomTabNavigator<MainTabParamList>();

export const TabNavigator = () => {
  const { tt } = useLanguage();
  return (
    <Tab.Navigator
      tabBar={(props) => (
        <>
          <PartySessionBar placement="tabs" />
          <BottomTabBar {...props} />
        </>
      )}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: '#E50914',
        tabBarInactiveTintColor: '#8c8c8c',
        tabBarStyle: {
          backgroundColor: '#000000',
          borderTopColor: '#1f1f1f',
          borderTopWidth: 1,
        },
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          tabBarLabel: tt('tabs.home'),
          tabBarIcon: ({ color, size }) => <HomeIcon color={color} size={size} />,
        }}
      />
      <Tab.Screen
        name="Search"
        component={SearchScreen}
        options={{
          tabBarLabel: tt('tabs.search'),
          tabBarIcon: ({ color, size }) => (
            <SearchIcon color={color} size={size} />
          ),
        }}
      />
      {/* v4.5.0 — the YouTube tab: search + trending on the NewPipe
          engine, one tap from solo play or a synced room. */}
      <Tab.Screen
        name="YouTube"
        component={YouTubeScreen}
        options={{
          tabBarLabel: tt('tabs.youtube'),
          tabBarIcon: ({ color, size }) => (
            <YoutubeIcon color={color} size={size} />
          ),
        }}
      />
      {/* v4.6.0 — the Live TV tab: free-to-air channels by country on the
          public iptv-org index, solo live play or a synced room whose
          host switches channels from inside the room. */}
      <Tab.Screen
        name="LiveTV"
        component={LiveTVScreen}
        options={{
          tabBarLabel: tt('tabs.tv'),
          tabBarIcon: ({ color, size }) => (
            <TvIcon color={color} size={size} />
          ),
        }}
      />
      <Tab.Screen
        name="Rooms"
        component={RoomsScreen}
        options={{
          tabBarLabel: tt('tabs.rooms'),
          tabBarIcon: ({ color, size }) => (
            <RoomsIcon color={color} size={size} />
          ),
        }}
      />
      <Tab.Screen
        name="Downloads"
        component={DownloadsScreen}
        options={{
          tabBarLabel: tt('tabs.downloads'),
          tabBarIcon: ({ color, size }) => (
            <DownloadIcon color={color} size={size} />
          ),
        }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsScreen}
        options={{
          tabBarLabel: tt('tabs.settings'),
          tabBarIcon: ({ color, size }) => (
            <SettingsIcon color={color} size={size} />
          ),
        }}
      />
    </Tab.Navigator>
  );
};
