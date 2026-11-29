module.exports = {
    packagerConfig: {
        asar: true,
        name: 'Huddle',
        icon: 'src/assets/logo',
    },
    rebuildConfig: {},
    makers: [
        {
            name: '@electron-forge/maker-squirrel',
            config: {
                name: 'huddle',
                productName: 'Huddle',
                authors: 'Huddle',
                description: 'Video meetings with audio, video, screen share and chat',
                setupIcon: 'src/assets/logo.ico',
            },
        },
        { name: '@electron-forge/maker-dmg', platforms: ['darwin'] },
        { name: '@electron-forge/maker-zip', platforms: ['darwin', 'linux'] },
        {
            name: '@reforged/maker-appimage',
            platforms: ['linux'],
            config: { options: { name: 'Huddle', productName: 'Huddle', categories: ['Network'], icon: 'src/assets/logo.png' } },
        },
    ],
    plugins: [{ name: '@electron-forge/plugin-auto-unpack-natives', config: {} }],
};
